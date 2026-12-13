import SystemConfig from '../models/SystemConfig';
import type { ClientSession } from 'mongoose';
import { PORTAL_CONFIG_KEY } from './portalPause';
import { withSharedWriteTransaction } from './transaction';

export const PASSWORD_CHANGES_PAUSED = 'Password changes are temporarily paused.';

export async function arePasswordChangesPaused() {
  return Boolean(await SystemConfig.exists({
    configKey: PORTAL_CONFIG_KEY, passwordChangesPaused: true,
  }));
}

export function withPasswordWrite<T>(write: (session: ClientSession) => Promise<T>) {
  return withSharedWriteTransaction(async (session) => {
    // Write the same document as the admin toggle to serialize changes across instances.
    const previous = await SystemConfig.findOneAndUpdate(
      { configKey: PORTAL_CONFIG_KEY },
      { $inc: { passwordWriteVersion: 1 } },
      { session, upsert: true, returnDocument: 'before', timestamps: false, setDefaultsOnInsert: false },
    ).select('passwordChangesPaused').lean();
    return previous?.passwordChangesPaused === true ? null : write(session);
  });
}
