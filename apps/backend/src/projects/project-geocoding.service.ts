import {
  ForbiddenException,
  HttpException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthorizationService } from '../auth/authorization.service.js';
import { requiredText } from './project-input.js';
import { permissions as p } from './project-permissions.js';

type AddressMatch = { label: string; latitude: number; longitude: number };

@Injectable()
export class ProjectGeocodingService {
  private readonly cache = new Map<
    string,
    { expires: number; matches: AddressMatch[] }
  >();
  private lastRequest = 0;

  constructor(private readonly auth: AuthorizationService) {}

  async search(actor: string, value: unknown) {
    const address = requiredText(value, 'address', 200);
    if (
      !(await this.auth.grants(actor, [p.sitesManage, p.warehousesManage]))
        .length
    ) {
      throw new ForbiddenException(
        'Location management permission is required',
      );
    }
    const endpoint = process.env.REBUILD_GEOCODER_URL;
    const userAgent = process.env.REBUILD_GEOCODER_USER_AGENT;
    if (!endpoint || !userAgent)
      throw new ServiceUnavailableException(
        'Address search is unavailable. Enter coordinates manually.',
      );
    const key = address.toLowerCase();
    const now = Date.now();
    const saved = this.cache.get(key);
    if (saved && saved.expires > now) return saved.matches;
    if (now - this.lastRequest < 1100)
      throw new HttpException(
        'Address search is busy. Try again in a moment.',
        429,
      );
    this.lastRequest = now;
    try {
      const url = new URL(endpoint);
      if (
        url.protocol !== 'https:' &&
        !(
          url.protocol === 'http:' &&
          ['localhost', '127.0.0.1'].includes(url.hostname)
        )
      ) {
        throw new Error('Invalid provider');
      }
      url.searchParams.set('q', address);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('limit', '5');
      const response = await fetch(url, {
        headers: { 'User-Agent': userAgent, Accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(6000),
      });
      if (!response.ok) throw new Error('Search failed');
      const raw: unknown = await response.json();
      if (!Array.isArray(raw)) throw new Error('Invalid search result');
      const matches = raw.slice(0, 5).flatMap((candidate: unknown) => {
        if (
          !candidate ||
          typeof candidate !== 'object' ||
          !('lat' in candidate) ||
          !('lon' in candidate) ||
          !('display_name' in candidate) ||
          typeof candidate.lat !== 'string' ||
          typeof candidate.lon !== 'string' ||
          !candidate.lat.trim() ||
          !candidate.lon.trim() ||
          typeof candidate.display_name !== 'string'
        )
          return [];
        const latitude = Number(candidate.lat);
        const longitude = Number(candidate.lon);
        if (
          !Number.isFinite(latitude) ||
          !Number.isFinite(longitude) ||
          Math.abs(latitude) > 90 ||
          Math.abs(longitude) > 180
        )
          return [];
        return [
          { latitude, longitude, label: candidate.display_name.slice(0, 500) },
        ];
      });
      if (this.cache.size >= 200) {
        const oldest = this.cache.keys().next().value;
        if (oldest !== undefined) this.cache.delete(oldest);
      }
      this.cache.set(key, { expires: now + 86_400_000, matches });
      return matches;
    } catch {
      throw new ServiceUnavailableException(
        'Address search is unavailable. Enter coordinates manually or use the map.',
      );
    }
  }
}
