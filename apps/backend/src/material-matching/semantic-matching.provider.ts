import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { Injectable, Logger } from '@nestjs/common';
import type { FeatureExtractionPipeline } from '@huggingface/transformers';

const defaultModel = 'onnx-community/paraphrase-multilingual-MiniLM-L12-v2-ONNX';
const defaultRevision = 'd4c06bf0d7680171ac30042a1387e1fdb7a90021';
const maximumInputs = 66;
const batchSize = 8;
const cacheLimit = 512;

type Vector = Float32Array;
type State = 'DISABLED' | 'COLD' | 'INITIALIZING' | 'READY' | 'UNAVAILABLE';

function inputText(text: string) {
  return Array.from(text.normalize('NFC').trim()).slice(0, 1_500).join('');
}

function digest(text: string) {
  return createHash('sha256').update(text).digest('hex');
}

export function cosine(a: Vector, b: Vector) {
  if (!a.length || a.length !== b.length) throw new Error('Invalid embedding dimensions');
  let dot = 0;
  let lengthA = 0;
  let lengthB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    lengthA += a[i] * a[i];
    lengthB += b[i] * b[i];
  }
  const similarity = dot / Math.sqrt(lengthA * lengthB);
  if (!Number.isFinite(similarity)) throw new Error('Invalid embedding values');
  return Math.min(1, Math.max(-1, similarity));
}

export function normalizedSimilarity(similarity: number) {
  if (!Number.isFinite(similarity)) throw new Error('Invalid cosine similarity');
  return (Math.max(-1, Math.min(1, similarity)) + 1) / 2;
}

@Injectable()
export class SemanticMatchingProvider {
  private readonly logger = new Logger(SemanticMatchingProvider.name);
  private readonly enabled = process.env.MATCHING_AI_ENABLED === 'true';
  readonly model = process.env.MATCHING_AI_MODEL || defaultModel;
  readonly revision = process.env.MATCHING_AI_MODEL_REVISION || (this.model === defaultModel ? defaultRevision : '');
  readonly cacheDir = resolve(process.env.MATCHING_AI_CACHE_DIR || '.matching-model-cache');
  private readonly allowDownload = process.env.MATCHING_AI_ALLOW_MODEL_DOWNLOAD === 'true';
  private readonly timeout = Math.max(100, Math.min(
    this.allowDownload ? 600_000 : 120_000,
    Number(process.env.MATCHING_AI_TIMEOUT_MS) || 10_000,
  ));
  private state: State = this.enabled ? 'COLD' : 'DISABLED';
  private pipeline?: Promise<FeatureExtractionPipeline>;
  private active = false;
  private retryAfter = 0;
  private reason: string | null = null;
  private readonly cache = new Map<string, Vector>();
  private hits = 0;
  private misses = 0;

  status() {
    return { state: this.state, reason: this.reason, model: this.model, revision: this.revision,
      runtime: 'Transformers.js 4.3.2 / ONNX CPU', dtype: 'q8', pipelineVersion: '1' };
  }

  cacheStats() {
    return { entries: this.cache.size, hits: this.hits, misses: this.misses };
  }

  private initialize() {
    if (!this.pipeline) {
      this.state = 'INITIALIZING';
      this.pipeline = (async () => {
        if (!/^[\w.-]+\/[\w.-]+$/.test(this.model) || !/^[a-f0-9]{40}$/.test(this.revision)) {
          throw new Error('A repository and a pinned 40-character model revision are required');
        }
        const { env, pipeline } = await import('@huggingface/transformers');
        env.allowLocalModels = true;
        env.allowRemoteModels = this.allowDownload;
        env.useFSCache = true;
        env.useBrowserCache = false;
        const cacheRoot = resolve(this.cacheDir, this.revision);
        env.localModelPath = resolve(cacheRoot, 'local') + '/';
        const extract = await pipeline('feature-extraction', this.model, {
          device: 'cpu', dtype: 'q8', revision: this.revision, cache_dir: cacheRoot,
          local_files_only: !this.allowDownload,
          session_options: { intraOpNumThreads: 2, interOpNumThreads: 1 },
        });
        const tokenizerConfig = (extract.tokenizer as unknown as {
          _tokenizerConfig?: { model_max_length?: number };
        })._tokenizerConfig;
        if (!tokenizerConfig)
          throw new Error('Transformers.js tokenizer length configuration is unavailable');
        tokenizerConfig.model_max_length = Math.min(
          extract.tokenizer.model_max_length || 128,
          128,
        );
        return extract;
      })().catch((error: unknown) => {
        this.pipeline = undefined;
        throw error;
      });
    }
    return this.pipeline;
  }

  async embed(texts: readonly string[]) {
    if (!this.enabled) throw new Error('AI matching is disabled');
    if (this.active) throw new Error('AI inference is busy');
    if (Date.now() < this.retryAfter) throw new Error(this.reason ?? 'AI is temporarily unavailable');
    const inputs = texts.map(inputText);
    if (!inputs.length || inputs.length > maximumInputs || inputs.some((value) => !value)) {
      throw new Error('AI input is empty or exceeds the workload limit');
    }
    this.active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const work = this.embedInputs(inputs).finally(() => { this.active = false; });
    try {
      const result = await Promise.race([
        work,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('AI initialization or inference timed out')), this.timeout);
        }),
      ]);
      this.state = 'READY';
      this.reason = null;
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.state = 'UNAVAILABLE';
      this.reason = message.includes('timed out') ? message : 'Local model initialization or inference failed. Check the backend log.';
      this.retryAfter = Date.now() + 30_000;
      this.logger.warn(message);
      throw new Error(this.reason);
    } finally {
      clearTimeout(timer);
    }
  }

  private async embedInputs(inputs: string[]) {
    const keyed = inputs.map((input) => ({ key: digest(input), input }));
    const cached = new Map<string, Vector>();
    const missing = new Map<string, string>();
    for (const { key, input } of keyed) {
      const vector = this.cache.get(key);
      if (vector) {
        this.hits++;
        this.cache.delete(key);
        this.cache.set(key, vector);
        cached.set(key, vector);
      } else if (!missing.has(key)) {
        this.misses++;
        missing.set(key, input);
      }
    }
    if (missing.size) {
      const extract = await this.initialize();
      const entries = [...missing];
      for (let offset = 0; offset < entries.length; offset += batchSize) {
        const batch = entries.slice(offset, offset + batchSize);
        const output = await extract(batch.map(([, input]) => input), {
          pooling: 'mean', normalize: true,
        });
        if (output.dims.length !== 2 || output.dims[0] !== batch.length || output.dims[1] !== 384) {
          throw new Error('Model did not return 384-dimensional sentence embeddings');
        }
        const values = output.tolist() as number[][];
        for (const [index, [key]] of batch.entries()) {
          const vector = Float32Array.from(values[index]);
          cosine(vector, vector);
          cached.set(key, vector);
          this.cache.set(key, vector);
          if (this.cache.size > cacheLimit) {
            const oldest = this.cache.keys().next();
            if (!oldest.done) this.cache.delete(oldest.value);
          }
        }
      }
    }
    return keyed.map(({ key }) => {
      const vector = cached.get(key);
      if (!vector) throw new Error('Missing embedding');
      return vector;
    });
  }
}
