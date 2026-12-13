import connectToDatabase from './mongodb';
import SystemConfig from '../models/SystemConfig';

export const PORTAL_CONFIG_KEY = 'portal';
export const DEFAULT_PORTAL_PAUSE_REASON =
  'The portal is temporarily unavailable while the administrator performs maintenance.';

export type PortalStatus = {
  paused: boolean;
  reason: string;
  authenticatorEnabled: boolean;
  passwordChangesPaused: boolean;
};

const PORTAL_PAUSE_CACHE_MS = 5_000;
let cachedPortalPause: { value: PortalStatus; expiresAt: number } | null = null;
let portalPauseRead: Promise<PortalStatus> | null = null;
let portalPauseCacheGeneration = 0;

export function invalidatePortalPauseCache(): void {
  cachedPortalPause = null;
  portalPauseRead = null;
  portalPauseCacheGeneration += 1;
}

export async function getPortalPause(): Promise<PortalStatus> {
  if (cachedPortalPause && cachedPortalPause.expiresAt > Date.now()) {
    return cachedPortalPause.value;
  }
  if (portalPauseRead) return portalPauseRead;

  const readGeneration = portalPauseCacheGeneration;
  const read = (async () => {
    await connectToDatabase();
    const config = await SystemConfig.findOne({ configKey: PORTAL_CONFIG_KEY })
      .select('portalPaused portalPauseReason authenticatorEnabled passwordChangesPaused')
      .lean();
    const value = {
      paused: config?.portalPaused === true,
      reason: String(config?.portalPauseReason || DEFAULT_PORTAL_PAUSE_REASON),
      authenticatorEnabled: config?.authenticatorEnabled !== false,
      passwordChangesPaused: config?.passwordChangesPaused === true,
    };
    if (readGeneration === portalPauseCacheGeneration) {
      cachedPortalPause = { value, expiresAt: Date.now() + PORTAL_PAUSE_CACHE_MS };
    }
    return value;
  })();
  portalPauseRead = read;

  try {
    return await read;
  } finally {
    if (portalPauseRead === read) portalPauseRead = null;
  }
}
