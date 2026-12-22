# Intelligent Material Matching

The Material Matching workspace at `/material-matching` manages draft and submitted material requests, compares recommendation modes, and confirms exact-material inventory holds. Run and comparison do not change stock, create movements or transfers, or advance fulfillment. Confirmation creates reservations and a `MATCH_CONFIRMED` audit event in one serializable transaction. Any future transfer follows its own workflow and approvals.

## Architecture and compatibility

ReBuild's original algorithm (1.0.0) used exact material, usable stock, site or warehouse priority, coverage, and single-batch proposals. Version 2.0.0 adds a typed constraints evaluator, shared inventory eligibility, Haversine proximity, additive scoring, and local semantic evidence. ReBuild implements the constraints, scoring, allocation, authorization and reservation logic. The pretrained MiniLM weights and ONNX Runtime are external components. Cosine similarity and Haversine are established mathematical methods.

The material request service validates requirements on create, add item and update draft item. The matching and confirmation services use the same authoritative destination, stock and commitment path. AI first reads a short authorized snapshot, performs inference outside the database transaction, and then uses a fresh serializable snapshot for the result. A text change that would invalidate embedding evidence triggers a Standard fallback. Comparison ranks the same fresh snapshot twice and does not persist either result.

The additive migration `20261204193000_matching_execution_metadata` adds nullable JSONB `MatchResult.metadata`. Version 1 scores and records are historical. Version 2 metadata records requested and actual mode, scoring version and weights, model revision and state, fallback reason, original and already-covered demand, the selected batch, timing and confirmation evidence. Historical null metadata and null expirations are supported. Each persisted version 2 result expires exactly **15 minutes (900 seconds) after `executedAt`**. Confirmation rejects the result at or after `expiresAt`. Comparison and already-covered responses have `id: null`.

## Requirements JSON v1

```json
{
  "version": 1,
  "allowAlternatives": true,
  "description": "حديد تسليح مضلع لقواعد خرسانية",
  "attributes": [
    {
      "attributeId": "3cb08ddb-6e07-42c2-a328-dc4d346b2761",
      "operator": "range",
      "unit": "mm",
      "min": 16,
      "max": 20
    }
  ]
}
```

Attribute IDs come from the requested material's category. `attributes` is required in a v1 object and can be empty. A null value uses catalog hard constraints with no preferences, descriptions or alternatives. An omitted value on item update preserves the existing object. Draft-only request lifecycle rules continue to apply.

| Type | Operators and values |
| --- | --- |
| NUMBER | `eq`, `min`, `max` use finite JSON numbers as `value`. `range` uses inclusive `min` and `max` in order. Numeric magnitude is bounded to the JavaScript safe integer range. Use the catalog's exact unit where defined. |
| STRING | `eq` uses Unicode NFKC, trims, collapses whitespace, and compares using locale-independent lowercase. The input can contain up to 500 characters. |
| BOOLEAN | `eq` uses JSON `true` or `false` with exact equality. |
| ENUM | `eq` uses one configured option. `in` uses a nonempty array of unique configured options. Option matching is exact. |

The API accepts up to 100 unique rules and 500 characters of matching description. It rejects unknown fields, attributes or operators, duplicates, invalid units and invalid types. Use `range` to combine bounds. Catalog `isRequired` describes completeness. `isHardConstraint` makes the requested material's catalog value a mandatory equality baseline. An explicit rule on that attribute is an additional condition, and a rule excluding the baseline is rejected. Relaxations or range-based engineering equivalencies require a future explicit policy. Missing or invalid mandatory values fail closed. A missing soft value earns zero for that preference.

### Advisory alternatives

An item must opt in. Discovery covers at most 64 different active materials in the requested category and unit, ordered by ID before semantic inference. Each must have visible, otherwise usable stock with an active source and valid dates. Advisory responses expose catalog and technical information rather than alternative stock IDs, quantities, suppliers or locations. Existing single-batch commitments suppress alternative discovery.

The environment variable `MATCHING_ADVISORY_SUBSTITUTIONS` accepts a JSON array of directed rules with `companyId`, `requestedCode`, `alternativeCode` and a required authorization `reference`. An operator maintains the approved references. Same-category or semantic similarity cannot override technical validation. The response classifies examined materials as `PERMITTED_ALTERNATIVE`, `AUTHORIZATION_REQUIRED` or `TECHNICALLY_INCOMPATIBLE`. Technically passing advisories appear first, then cosine when available, soft preference and material code. The reserved-stock and fulfillment contracts currently require the exact material ID, so every alternative is isolated from operational ranking, coverage and confirmation. A future operational substitution will require compatible downstream contracts and explicit acknowledgement.

## Scoring, distance and allocation

These initial project weights are design choices.

| Score component | Standard | AI-Assisted |
| --- | ---: | ---: |
| Technical and soft preferences | 40 | 35 |
| Exact material | 20 | 15 |
| Quantity coverage | 15 | 15 |
| Location priority | 10 | 10 |
| Geographic distance | 10 | 10 |
| Expiry priority | 5 | 5 |
| Semantic similarity | 0 | 10 |

- Technical score is `weight × (0.5 + 0.5 × softPreference)` after all mandatory checks pass. Soft preference is the fraction of applicable requested soft rules satisfied. With no soft rules it is 1. Exact stock for one material shares its catalog attributes, so a preference affects its displayed technical score uniformly. It can distinguish different advisory variants.
- Exact material earns its full weight for operational candidates. Quantity points are `weight × min(eligible, demand) / demand`. Allocation math remains Decimal. Only the bounded score or percentage becomes a JavaScript number.
- Location multipliers are 1 for the destination site, 0.8 for the receiving project's warehouse, 0.6 for another site in the receiving project, 0.4 for a central warehouse and 0.2 for another authorized location.
- Haversine uses a mean Earth radius of 6,371.0088 km and the destination Site and source Site or Warehouse coordinates. Distance points are `weight × max(0, 1 − distanceKm / 100)`. Missing or invalid coordinates earn zero distance points and display as unavailable. Coordinates estimate straight-line distance. OSRM routing, transport cost and delivery time belong to optimization.
- Expiry points are `weight × max(0, 1 − daysUntilExpiry / 90)`. Undated batches earn zero expiry points. Expiry is inclusive by UTC calendar date. Known dates earlier than today or the required-by date are ineligible. For equal scores and quantity, earlier dated stock takes precedence under FEFO, with undated stock last.
- Cosine is the normalized dot product. Semantic points are `10 × (clamp(cosine, −1, 1) + 1) / 2`. Similarity measures text relatedness. It is independent of engineering validation.
- The engine rounds each component to two decimals and sums the components. Ties resolve by descending eligible quantity, ascending known expiry then stock ID. For a single-batch item, select the batch with greatest valid achievable coverage, then the one with the best-ranked stock. Multiple eligible rows of that batch can contribute across locations.

For example, a same-site exact stock with half the remaining quantity, half the soft preferences satisfied, a batch expiring in nine days and unavailable coordinates earns `30 + 20 + 7.5 + 10 + 0 + 4.5 = 72` in Standard. With measured cosine 0.5 it earns `26.25 + 15 + 7.5 + 10 + 0 + 4.5 + 7.5 = 70.75` in AI-Assisted.

An operational candidate represents authorized stock passing company and source relationship checks, lifecycle, supplier/owner, material/category, unit, date and availability checks. Stock commitments come from usable balances. Free stock is usable minus allocations and unallocated active reservations. The receiving project's unused allocation is added to free stock, while every other project's allocation remains protected. Matching and confirmation share the inventory availability utility and reject inconsistent ledgers. All reservations with status ACTIVE count until settled by the reservation lifecycle.

Remaining demand equals requested quantity minus the ACTIVE and CONSUMED reservation ledger. A result's `requestedQuantity` is remaining demand before the run. `remainingQuantity` is uncovered after proposal. Eligible rows beyond the proposal remain available to downstream consumers with zero proposed quantity. Existing single-batch commitments restrict the candidates themselves. Fully covered requests produce `ALREADY_COVERED` without writing a zero-demand row.

## Local AI setup

The default model is Apache-2.0 [ONNX Community multilingual MiniLM](https://huggingface.co/onnx-community/paraphrase-multilingual-MiniLM-L12-v2-ONNX) pinned at [d4c06bf0d7680171ac30042a1387e1fdb7a90021](https://huggingface.co/onnx-community/paraphrase-multilingual-MiniLM-L12-v2-ONNX/commit/d4c06bf0d7680171ac30042a1387e1fdb7a90021). It is an ONNX distribution of [Sentence Transformers multilingual MiniLM](https://huggingface.co/sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2). Transformers.js 3.8.1 uses ONNX Runtime Node 1.21.0 with quantized `q8` weights on CPU. The provider mean-pools masked token embeddings and L2 normalizes 384-dimensional vectors.

| Environment variable | Default |
| --- | --- |
| `MATCHING_AI_ENABLED` | Disabled unless `true` |
| `MATCHING_AI_MODEL` | Pinned ONNX Community repository |
| `MATCHING_AI_MODEL_REVISION` | Pinned revision for the default repository. Supply a full commit SHA for overrides. |
| `MATCHING_AI_CACHE_DIR` | `.matching-model-cache` relative to the backend working directory |
| `MATCHING_AI_ALLOW_MODEL_DOWNLOAD` | Disabled unless `true` |
| `MATCHING_AI_TIMEOUT_MS` | 10,000 ms. Maximum 120,000 ms offline or 600,000 ms during explicit downloads. |

From `apps/backend`, use Node 26 (verified with 26.13.1) and npm. Install the locked dependencies, including the native ONNX package, then generate the Prisma client before compiling. Generation and model warm-up require no database connection. The first warm-up requires HTTPS access to the public model repository and its download host.

```powershell
npm ci
npm exec -- prisma generate --config prisma7.config.ts
npm run build
$env:MATCHING_AI_ENABLED='true'
$env:MATCHING_AI_ALLOW_MODEL_DOWNLOAD='true'
$env:MATCHING_AI_TIMEOUT_MS='600000'
node dist/material-matching/warm-model.js
$env:MATCHING_AI_ALLOW_MODEL_DOWNLOAD='false'
$env:MATCHING_AI_TIMEOUT_MS='10000'
node dist/material-matching/warm-model.js
```

Use the second invocation to confirm the files work with downloads disabled. Run these commands from the same backend directory or set the same absolute `MATCHING_AI_CACHE_DIR` for both invocations. Put a custom cache outside the checkout. If an interrupted first download leaves a truncated file, use a fresh cache directory or replace the interrupted artifact from the same pinned repository. Model weights, evaluation output and cache files stay local. An inference request never sends material or request text outside the process. An approved download requests only the public model and tokenizer files.

The provider builds text from catalog names, codes, category, descriptions and valid named specifications. The optional user description comes first in the query. It accepts 1,500 Unicode characters and up to 128 model tokens per input. One job runs at a time, in groups of eight, with up to 66 inputs per request. The singleton caches 512 vectors by a hash of the normalized model input, so edits naturally miss the cache. The model cache is revision-scoped. Disabled, cold, initializing, ready and unavailable states are exposed to authorized users. If initialization, inference, or capacity fails, AI-Assisted requests use the full Standard configuration and return the reason without semantic scores.

## Evaluation

`tools/matching-evaluation-data.json` contains six English and Arabic queries over 16 synthetic materials. Relevance, technical eligibility and permitted pairs were labeled before inference. These synthetic labels require engineering review before broader use.

The retrieval benchmark ranks all 16 materials for each query. The baseline puts the known requested material ID first and sorts the rest by ID. The semantic ranking uses cosine similarity alone, including for wrong units and categories. Precision@5, recall@5, MRR, and top-1 measure these two retrieval rankings.

A separate operational exercise uses the production technical evaluator, scoring and exact-material allocation with fixture quantities. It holds location inputs constant and omits live inventory, reservations, geography, and authorization. Its coverage and hard-constraint measurements apply to these fixtures. The full hybrid workflow is covered separately by automated and manual acceptance checks.

```powershell
$env:MATCHING_AI_ENABLED='true'
$env:MATCHING_AI_ALLOW_MODEL_DOWNLOAD='false'
node dist/material-matching/matching-evaluation.js
```

Windows, Node 26.13.1, local CPU, download-disabled run.

| Retrieval metric | Exact-ID baseline | Cosine only |
| --- | ---: | ---: |
| Precision@5 | 0.4000 | 0.3333 |
| Recall@5 | 0.8333 | 0.7778 |
| MRR | 1.0000 | 0.8056 |
| Top-1 relevance | 100% | 66.67% |

| Synthetic operational metric | Standard weights | AI-Assisted weights |
| --- | ---: | ---: |
| Mean operational quantity coverage | 80.31% | 80.31% |
| Operational hard violations | 0 | 0 |
| Technical labels disagreed with | 0 | 0 |

In-memory evaluation took 5.49 ms for Standard and 1.35 ms for AI-Assisted, excluding embeddings and database work. Cold initialization and 22 embeddings took 4,215 ms. A second distinct batch took 399 ms. Reusing the first batch rounded to 0 ms and recorded 22 hits, with 44 misses across the two distinct batches. The independent smoke returned 384 dimensions, Arabic/English rebar cosine 0.5208 and unrelated paint cosine 0.2076 in 2,229 ms. On the Arabic concrete query, recall was 0.5 for the exact-ID baseline and 1.0 for cosine. Aggregate cosine retrieval scored below the exact-ID baseline. For the 16 mm English query the top cosine hit had a different inventory unit (0.9107) and another had the wrong grade (0.8816). Both failed operational eligibility. The HTTP contract suite uses a controlled provider fixture.

## API and authorization

| Request | Contract |
| --- | --- |
| `GET /material-matching/context` | Lists destination sites and effective request/matching permissions for the authenticated user. |
| `POST /material-requests` | Creates the draft and optionally inline items with v1 requirements. Requires `material_requests.create`. |
| `POST /material-requests/:id/items` and `PATCH /material-requests/:id/items/:itemId` | Add or update draft items including requirements. Require `material_requests.update`. |
| `POST /material-requests/:id/submit` | Submits through existing lifecycle. Requires `material_requests.submit`. |
| `POST /material-matching/request-items/:requestItemId/run` | Optional `{ "mode": "STANDARD" }` or `AI_ASSISTED`. Default Standard. Saves one operational execution with positive remaining demand. |
| `POST /material-matching/request-items/:requestItemId/compare` | Returns `standard` and `aiAssisted` previews against a shared snapshot. |
| `GET /material-matching/request-items/:requestItemId/ai-status` | Returns the local provider state. Run, comparison and status require destination `material_matching.run`. |
| `GET /material-matching/request-items/:requestItemId/results` and `GET /material-matching/results/:id` | Require destination `material_matching.read` plus visibility of all persisted candidate sources. Empty results still require destination permission. |
| `POST /material-matching/results/:id/confirm` | Requires destination `material_matching.confirm` and current source `reservation.create` scope. Uses the authenticated user's identity. |

Run and comparison only consider sources where the actor can create reservations. Confirmation verifies the request status, commitments, technical baseline, units, location and supplier status, permissions, eligibility, quantities and expiry in the same transaction as the reservations and audit entry. It distributes holds to unallocated stock first and then to the receiving project's allocation. Expired, duplicate and stale results return a conflict. Confirmations leave on-hand balances and request status untouched.

## Transfer vs. Purchase Optimization contract

Reviewed read-only at `e4c9489` alongside demand `6a61344`, what-if `dce44a5` and procurement `5a6913e`. The optimizer reads the latest non-expired `MatchResult.id`, `requestItemId`, `executedAt`, `expiresAt` and uses every `MatchCandidate.inventoryStockId`, `eligibleQuantity` and `rank`. It keeps exact material IDs and their pricing. Match results include all eligible operational rows, including zero proposals. Advisory records and preview executions cannot enter that query. The matching HTTP contract test runs that query shape and validates downstream inputs. Combined-branch integration remains unverified.

Known cross-branch work includes the optimizer's exact-ID filter, verified supplier quotation specs, revalidation of stored technical eligibility, and respect for existing single-batch commitments in downstream routes. The optimizer and matching currently differ in some allocation and active-reservation availability rules. Consumers must rerun expired results. Existing fulfillment locations, rates, supplier quotations and supplier quantity commitments remain owned by optimization. Reservation and Transfer Logistics will handle cross-project dispatch and approvals.

## Manual acceptance

The fixture generator writes randomized, local-only accounts to the ignored `.env.matching-demo.json`. The acceptance launcher verifies both the local port and connected database before running any commands. From `apps/backend`, use the existing authorized local ReBuild PostgreSQL instance and normal backend `.env`. The launcher changes the database target to `rebuild_matching_qa` before connecting. A first-time isolated database must already exist. With the local `rebuild-postgres` container, create it using `docker exec rebuild-postgres createdb -U rebuild_user -O rebuild_user rebuild_matching_qa`.

```powershell
node --env-file=.env tools/matching-database.mjs acceptance migrate
node --env-file=.env tools/matching-database.mjs acceptance demo
$env:PORT='3015'
$env:MATCHING_AI_ENABLED='true'
$env:MATCHING_AI_ALLOW_MODEL_DOWNLOAD='false'
$env:MATCHING_ADVISORY_SUBSTITUTIONS=ConvertTo-Json -Compress -InputObject @((Get-Content -Raw .env.matching-demo.json | ConvertFrom-Json).policies)
node --env-file=.env tools/matching-database.mjs acceptance serve
```

From `apps/web` in a second shell:

```powershell
$env:VITE_API_PROXY_TARGET='http://127.0.0.1:3015'
npm run dev -- --host 127.0.0.1 --port 5174 --strictPort
```

1. Sign in as the requester at `http://127.0.0.1:5174/material-matching` and select the matching QA company, Harbor Tower and Harbor East.
2. Run Standard, run AI-Assisted, then Compare modes on **15 Standard and AI comparison**. Inspect scores, eligibility, geography, semantic evidence and unchanged history after comparison.
3. Inspect **08 Advisory substitution rule** and **09 Similar text, incompatible diameter**. A permitted catalog pair remains advisory and the wrong diameter stays out of operational candidates.
4. Check **10 Single batch at two locations** and **11 Existing single-batch commitment**. The latter only exposes the committed batch, with quantities from both authorized locations.
5. Run **14 Stale result after another hold** and keep its result in history. Run **16 Safe confirmation**, then as confirmer or manager confirm this second result. Inspect the created ACTIVE holds and stock balances for batch `HOLD-DIAGNOSTIC`. Return to the saved **14** result and confirm to exercise stale handling. Rerun **14** to see reduced coverage.
6. Run **17 Scope isolation (NO_MATCH)** as requester. Sign in as restricted and verify workspace access is denied and result URLs are forbidden. Try **18 Required-by date rejects early expiry** to verify dating.

`node tools/matching-smoke.mjs` from `apps/backend` validates all demo logins, scoped permissions, authenticated real AI and Standard runs, comparison isolation and the frontend proxy. It uses a separate smoke request and makes no holds.
