export {
  type CleanLoginLaunchOptions,
  type CleanLoginLaunchResult,
  launchCleanLoginBrowser,
} from './clean-login.js';
export {
  type BrowserChannel,
  type DetectedBrowser,
  locateRealBrowser,
} from './executable-locator.js';
export {
  HEADLESS_INSTANT_MOTION_CSS,
  HEADLESS_TELEMETRY_BLOCK_PATTERN,
  type LaunchBrowserSessionOptions,
  ManagedBrowserSession,
  SAFE_HEADLESS_CHROME_ARGS,
  applyHeadlessContextOptimizations,
  buildBrowserLaunchArgs,
  evictIdleSessionPages,
  patchHeadlessProfilePreferences,
  sanitizeHeadlessUserAgent,
} from './browser-session.js';
export {
  type AcquireSessionPageParams,
  ManagedBrowserPool,
  type ManagedBrowserPoolOptions,
  type OpenHeadedUrlParams,
} from './playwright-pool.js';
