import { NextRequest, NextResponse } from 'next/server';
import { requireCurrentUser } from '../../../../lib/security/auth';
import { JSON_BODY_LIMITS, readBoundedJson } from '../../../../lib/security/request';
import connectToDatabase from '../../../../lib/mongodb';
import {
  DEFAULT_PORTAL_PAUSE_REASON,
  invalidatePortalPauseCache,
  PORTAL_CONFIG_KEY,
} from '../../../../lib/portalPause';
import SystemConfig from '../../../../models/SystemConfig';

export async function PUT(req: NextRequest) {
  try {
    if (!await requireCurrentUser(req, ['admin'])) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }

    const json = await readBoundedJson(req, JSON_BODY_LIMITS.control);
    if (!json.ok) return json.response;
    const body = json.value as Record<string, unknown>;
    if (typeof body?.paused !== 'boolean') {
      return NextResponse.json({ error: 'Portal status must be paused or active.' }, { status: 400 });
    }

    const reason = String(body.reason || '').trim().slice(0, 500)
      || DEFAULT_PORTAL_PAUSE_REASON;

    await connectToDatabase();
    await SystemConfig.updateOne(
      { configKey: PORTAL_CONFIG_KEY },
      { $set: { portalPaused: body.paused, portalPauseReason: reason } },
      { upsert: true }
    );
    invalidatePortalPauseCache();

    return NextResponse.json({ paused: body.paused, reason });
  } catch (error) {
    console.error('Portal status update error:', error);
    return NextResponse.json({ error: 'Unable to update portal status.' }, { status: 500 });
  }
}

export async function PATCH(req: NextRequest) {
  try {
    if (!await requireCurrentUser(req, ['admin'])) {
      return NextResponse.json({ error: 'Administrator access is required.' }, { status: 403 });
    }

    const json = await readBoundedJson(req, JSON_BODY_LIMITS.control);
    if (!json.ok) return json.response;
    const body = json.value as { passwordChangesPaused?: unknown } | null;
    if (typeof body?.passwordChangesPaused !== 'boolean') {
      return NextResponse.json({ error: 'Password change status must be paused or active.' }, { status: 400 });
    }
    const setting = { passwordChangesPaused: body.passwordChangesPaused };

    await SystemConfig.updateOne(
      { configKey: PORTAL_CONFIG_KEY },
      { $set: setting },
      { upsert: true }
    );
    invalidatePortalPauseCache();

    return NextResponse.json(setting);
  } catch (error) {
    console.error('Portal setting update error:', error);
    return NextResponse.json({ error: 'Unable to save the portal setting.' }, { status: 500 });
  }
}
