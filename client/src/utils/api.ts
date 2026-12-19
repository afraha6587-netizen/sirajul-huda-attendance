import axios, { AxiosRequestConfig, AxiosResponse } from 'axios';

const getBaseURL = () => {
  const envUrl = (import.meta as any).env?.VITE_API_URL;
  if (envUrl && envUrl.trim() !== '') {
    return envUrl;
  }
  // Production fallback to live Render backend
  return 'https://sirajul-huda-attendance.onrender.com/api';
};

const api = axios.create({
  baseURL: getBaseURL(),
});

// Lightweight in-memory GET cache + in-flight request deduplication
// Automatically cleared whenever any POST/PUT/DELETE mutation succeeds
interface CacheEntry {
  response: AxiosResponse;
  expiresAt: number;
}

const getCache = new Map<string, CacheEntry>();
const inFlightGets = new Map<string, Promise<AxiosResponse>>();

// Skip caching for live attendance checks, auth, file downloads, and public lookups
const NO_CACHE_PREFIXES = [
  '/auth/',
  '/attendance/',
  '/database/',
  '/export/',
  '/public/student-',
];

// Longer TTL for slowly changing metadata, shorter TTL for reports/stats
function getCacheTTL(url: string): number {
  if (
    url.startsWith('/classes') ||
    url.startsWith('/subjects') ||
    url.startsWith('/teachers') ||
    url.startsWith('/class-subjects') ||
    url.startsWith('/academic-years') ||
    url.startsWith('/academic-months') ||
    url.startsWith('/settings')
  ) {
    return 60_000; // 60 seconds
  }
  return 20_000; // 20 seconds for dashboards, reports, lists
}

function shouldCacheGet(url: string, config?: AxiosRequestConfig): boolean {
  if (config?.responseType === 'blob' || config?.responseType === 'arraybuffer') return false;
  if (NO_CACHE_PREFIXES.some((prefix) => url.startsWith(prefix))) return false;
  return true;
}

function buildCacheKey(url: string, config?: AxiosRequestConfig): string {
  const paramsStr = config?.params ? JSON.stringify(config.params) : '';
  return `${url}?${paramsStr}`;
}

export function clearApiCache() {
  getCache.clear();
  inFlightGets.clear();
}

api.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => {
    const method = (response.config.method || 'get').toLowerCase();
    // Invalidate cached GET responses immediately after any write so data is always fresh
    if (method === 'post' || method === 'put' || method === 'patch' || method === 'delete') {
      clearApiCache();
    }
    return response;
  },
  (error) => {
    // Only auto-logout on 401 (expired/invalid auth token), NOT on 403 (forbidden / business rules)
    if (error.response?.status === 401) {
      clearApiCache();
      if (window.location.pathname !== '/login' && window.location.pathname !== '/portal') {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/login';
      }
    }
    return Promise.reject(error);
  }
);

// Transparently cache & deduplicate safe GET requests for instant page navigation
const originalGet = api.get.bind(api);
api.get = ((url: string, config?: AxiosRequestConfig) => {
  if (!shouldCacheGet(url, config)) {
    return originalGet(url, config);
  }

  const key = buildCacheKey(url, config);
  const now = Date.now();
  const cached = getCache.get(key);
  if (cached && cached.expiresAt > now) {
    return Promise.resolve(cached.response);
  }

  const existingPromise = inFlightGets.get(key);
  if (existingPromise) {
    return existingPromise;
  }

  const reqPromise = originalGet(url, config)
    .then((res) => {
      getCache.set(key, {
        response: res,
        expiresAt: Date.now() + getCacheTTL(url),
      });
      return res;
    })
    .finally(() => {
      inFlightGets.delete(key);
    });

  inFlightGets.set(key, reqPromise);
  return reqPromise;
}) as typeof api.get;

export default api;
