import { describe, expect, it } from 'vitest';
import { QuantAiError } from '../../src/errors.js';
import {
  QuantiDeviceRelay,
  computeApprovalSignature,
  parseDeviceMention,
  type MuseRelayEvent,
} from '../../src/muse/device-relay.js';

function captureQuantAiError(fn: () => unknown): QuantAiError {
  try {
    fn();
  } catch (error) {
    if (error instanceof QuantAiError) return error;
    throw error;
  }
  throw new Error('Expected the operation to throw QuantAiError');
}

function makeClock(start = 1_700_000_000_000) {
  let ms = start;
  return {
    now: (): Date => new Date(ms),
    advance: (delta: number): void => {
      ms += delta;
    },
    get ms(): number {
      return ms;
    },
  };
}

const BOUNDS = { x: 0, y: 0, width: 100, height: 40 };

describe('Wave 1A — Quanti Muse Hands device relay', () => {
  it('pairs each platform, rejects Android without an allowlist, and routes @mentions', () => {
    const relay = new QuantiDeviceRelay({ signingSecret: 'pair-secret' });

    const rejected = captureQuantAiError(() =>
      relay.pairDevice({
        tenantId: 't1',
        ownerId: 'u-alice',
        name: 'Pixel 9',
        alias: 'phone',
        platform: 'android',
      }),
    );
    expect(rejected).toBeInstanceOf(QuantAiError);
    expect(rejected.statusCode).toBe(400);
    expect(rejected.code).toBe('INVALID_REQUEST');

    const android = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Pixel 9',
      alias: 'phone',
      platform: 'android',
      allowedApps: ['com.quant.mail', 'com.quant.wallet'],
      capabilities: ['tap', 'type', 'read_tree'],
      batteryPct: 88,
      osVersion: '15',
    });
    expect(android.deviceId).toMatch(/^dev_[0-9a-f-]{36}$/);
    expect(android.status).toBe('online');
    expect(android.alias).toBe('phone');
    expect(android.allowedApps).toEqual(['com.quant.mail', 'com.quant.wallet']);

    const desktop = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Studio PC',
      alias: 'pc',
      platform: 'desktop',
      capabilities: ['screen', 'shell_read'],
    });
    const browser = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Chrome Companion',
      alias: 'browser',
      platform: 'browser',
    });

    expect(relay.listDevices('t1', 'u-alice')).toHaveLength(3);

    expect(parseDeviceMention('@Phone check my inbox')).toEqual({
      alias: 'phone',
      cleanedMessage: 'check my inbox',
    });
    expect(parseDeviceMention('@PC open the spreadsheet')).toEqual({
      alias: 'pc',
      cleanedMessage: 'open the spreadsheet',
    });
    expect(parseDeviceMention('@Mac render the deck')).toEqual({
      alias: 'mac',
      cleanedMessage: 'render the deck',
    });
    expect(parseDeviceMention('@Browser\topen docs')).toEqual({
      alias: 'browser',
      cleanedMessage: 'open docs',
    });
    expect(parseDeviceMention('@iPhone show notifications')).toEqual({
      alias: 'iphone',
      cleanedMessage: 'show notifications',
    });
    expect(parseDeviceMention('@Android pull the logs')).toEqual({
      alias: 'android',
      cleanedMessage: 'pull the logs',
    });
    expect(parseDeviceMention('@Unknown please ignore')).toEqual({
      alias: null,
      cleanedMessage: '@Unknown please ignore',
    });
    expect(parseDeviceMention('just a normal message')).toEqual({
      alias: null,
      cleanedMessage: 'just a normal message',
    });

    expect(relay.resolveDeviceByAlias('t1', 'u-alice', '@Phone')?.deviceId).toBe(android.deviceId);
    expect(relay.resolveDeviceByAlias('t1', 'u-alice', 'mac')?.deviceId).toBe(desktop.deviceId);
    expect(relay.resolveDeviceByAlias('t1', 'u-alice', 'browser')?.deviceId).toBe(browser.deviceId);
    expect(relay.resolveDeviceByAlias('t2', 'u-bob', 'phone')).toBeNull();
    expect(relay.resolveDeviceByAlias('t1', 'u-alice', 'toaster')).toBeNull();

    const pairedEvents = relay.getRecentEvents('t1', 'u-alice').filter((e) => e.type === 'device.paired');
    expect(pairedEvents).toHaveLength(3);
  });

  it('queues safe actions, leases them to the companion, and records frames with a tap ripple', () => {
    const clock = makeClock();
    const relay = new QuantiDeviceRelay({ now: clock.now, signingSecret: 'safe-secret' });
    const device = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Studio PC',
      alias: 'pc',
      platform: 'desktop',
    });

    const frame = relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1440,
      height: 900,
      activeApp: 'com.quant.notes',
      activeWindow: 'Notes — Draft',
      tree: [
        {
          id: 'btn-compose',
          text: 'Compose',
          bounds: { x: 10, y: 10, width: 120, height: 40 },
          clickable: true,
        },
      ],
    });
    expect(frame.capturedAt).toBe(clock.ms);
    expect(frame.tree).toHaveLength(1);
    expect(relay.listDevices('t1', 'u-alice')[0]?.latestFrame?.activeWindow).toBe('Notes — Draft');

    const screenshot = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'screenshot',
      targetApp: 'com.quant.notes',
      detail: 'Capture the current screen',
    });
    expect(screenshot.command.status).toBe('queued');
    expect(screenshot.approval).toBeUndefined();
    expect(screenshot.handoff).toBeUndefined();

    clock.advance(1);
    const tap = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'tap',
      targetApp: 'com.quant.notes',
      detail: 'Tap the Compose button',
    });
    expect(tap.command.status).toBe('queued');

    const leased = relay.pollQueuedCommands('t1', 'u-alice', device.deviceId);
    expect(leased).toHaveLength(2);
    expect(leased.every((command) => command.status === 'running')).toBe(true);
    expect(leased[0]?.commandId).toBe(screenshot.command.commandId);
    expect(leased[1]?.commandId).toBe(tap.command.commandId);
    expect(relay.listDevices('t1', 'u-alice')[0]?.status).toBe('busy');

    // Already leased: a second poll returns nothing.
    expect(relay.pollQueuedCommands('t1', 'u-alice', device.deviceId)).toHaveLength(0);

    clock.advance(250);
    const completedTap = relay.reportCommandResult({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      commandId: tap.command.commandId,
      ok: true,
      result: { tapped: 'Compose' },
      frame: {
        width: 1440,
        height: 900,
        activeApp: 'com.quant.notes',
        tree: [
          {
            id: 'btn-compose',
            text: 'Compose',
            bounds: { x: 10, y: 10, width: 120, height: 40 },
            clickable: true,
          },
        ],
        lastTap: { x: 70, y: 30, label: 'Compose', at: clock.ms },
      },
    });
    expect(completedTap.status).toBe('completed');
    expect(completedTap.result).toEqual({ tapped: 'Compose' });

    const afterTap = relay.listDevices('t1', 'u-alice')[0]?.latestFrame;
    expect(afterTap?.lastTap).toMatchObject({ x: 70, y: 30, label: 'Compose', at: clock.ms });
    expect(afterTap?.tree).toHaveLength(1);

    const completedShot = relay.reportCommandResult({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      commandId: screenshot.command.commandId,
      ok: true,
      frame: {
        width: 1440,
        height: 900,
        activeApp: 'com.quant.notes',
        imageDataUrl: 'data:image/png;base64,AAAA',
      },
    });
    expect(completedShot.status).toBe('completed');
    expect(relay.listDevices('t1', 'u-alice')[0]?.status).toBe('online');
    expect(relay.listDevices('t1', 'u-alice')[0]?.latestFrame?.imageDataUrl).toBe(
      'data:image/png;base64,AAAA',
    );
    expect(relay.listCommands('t1', 'u-alice', device.deviceId)).toHaveLength(2);

    clock.advance(10);
    const beat = relay.heartbeat({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      batteryPct: 63,
      status: 'busy',
      activeApp: 'com.quant.chat',
    });
    expect(beat.batteryPct).toBe(63);
    expect(beat.status).toBe('busy');
    expect(beat.lastHeartbeatAt).toBe(clock.ms);
    expect(beat.latestFrame?.activeApp).toBe('com.quant.chat');

    const lateResult = captureQuantAiError(() =>
      relay.reportCommandResult({
        tenantId: 't1',
        ownerId: 'u-alice',
        deviceId: device.deviceId,
        commandId: completedTap.commandId,
        ok: true,
      }),
    );
    expect(lateResult.statusCode).toBe(409);
    expect(lateResult.code).toBe('CONFLICT');

    const eventTypes = relay.getRecentEvents('t1', 'u-alice').map((event) => event.type);
    expect(eventTypes).toContain('device.frame');
    expect(eventTypes).toContain('command.queued');
    expect(eventTypes).toContain('command.running');
    expect(eventTypes).toContain('command.completed');
    expect(eventTypes).toContain('device.heartbeat');
  });

  it('gates destructive actions behind HMAC approvals, enforces single-use + TTL, and honors scoped grants', () => {
    const clock = makeClock();
    const relay = new QuantiDeviceRelay({
      now: clock.now,
      signingSecret: 'approval-secret',
      approvalTtlMs: 60_000,
    });
    const device = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Pixel 9',
      alias: 'phone',
      platform: 'android',
      allowedApps: ['com.quant.chat', 'com.quant.wallet'],
    });

    const send = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      chatId: 'chat-1',
      kind: 'send',
      targetApp: 'com.quant.chat',
      detail: 'Send the drafted message to Sam',
    });
    expect(send.command.status).toBe('pending_approval');
    expect(send.approval).toBeDefined();
    const approval = send.approval!;
    expect(approval.status).toBe('pending');
    expect(approval.approvalId).toMatch(/^apv_[0-9a-f-]{36}\.[0-9a-f]{32}$/);
    expect(approval.signature).toMatch(/^[0-9a-f]{64}$/);
    expect(approval.signature).toBe(computeApprovalSignature('approval-secret', approval));
    expect(approval.signature).not.toBe(computeApprovalSignature('other-secret', approval));
    expect(relay.listApprovals('t1', 'u-alice', 'pending')).toHaveLength(1);

    const decidedOnce = relay.decideApproval({
      tenantId: 't1',
      ownerId: 'u-alice',
      approvalId: approval.approvalId,
      decision: 'approve',
      scope: 'once',
    });
    expect(decidedOnce.approval.status).toBe('approved');
    expect(decidedOnce.approval.scope).toBe('once');
    expect(decidedOnce.command.status).toBe('queued');

    const replay = captureQuantAiError(() =>
      relay.decideApproval({
        tenantId: 't1',
        ownerId: 'u-alice',
        approvalId: approval.approvalId,
        decision: 'approve',
      }),
    );
    expect(replay.statusCode).toBe(409);
    expect(replay.code).toBe('APPROVAL_ALREADY_DECIDED');
    expect(replay.message).not.toContain(approval.signature);
    expect(replay.message).not.toContain(approval.approvalId);

    const removal = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'delete',
      targetApp: 'com.quant.wallet',
      detail: 'Delete the saved card',
    });
    expect(removal.command.status).toBe('pending_approval');
    const denied = relay.decideApproval({
      tenantId: 't1',
      ownerId: 'u-alice',
      approvalId: removal.approval!.approvalId,
      decision: 'deny',
    });
    expect(denied.approval.status).toBe('denied');
    expect(denied.command.status).toBe('denied');

    // `this_chat` grant: matching chat + kind + app auto-approves thereafter.
    clock.advance(1);
    const payOne = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      chatId: 'chat-9',
      kind: 'pay',
      targetApp: 'com.quant.wallet',
      detail: 'Pay invoice #1',
    });
    expect(payOne.command.status).toBe('pending_approval');
    relay.decideApproval({
      tenantId: 't1',
      ownerId: 'u-alice',
      approvalId: payOne.approval!.approvalId,
      decision: 'approve',
      scope: 'this_chat',
    });
    const payTwo = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      chatId: 'chat-9',
      kind: 'pay',
      targetApp: 'com.quant.wallet',
      detail: 'Pay invoice #2',
    });
    expect(payTwo.approval).toBeUndefined();
    expect(payTwo.command.status).toBe('queued');

    const payOtherChat = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      chatId: 'chat-other',
      kind: 'pay',
      targetApp: 'com.quant.wallet',
      detail: 'Pay invoice #3',
    });
    expect(payOtherChat.command.status).toBe('pending_approval');

    // `always` grant keyed by (tenant, owner, device, actionKind).
    clock.advance(1);
    const installOne = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'install',
      targetApp: 'com.quant.wallet',
      detail: 'Install the update',
    });
    expect(installOne.command.status).toBe('pending_approval');
    relay.decideApproval({
      tenantId: 't1',
      ownerId: 'u-alice',
      approvalId: installOne.approval!.approvalId,
      decision: 'approve',
      scope: 'always',
    });
    const installTwo = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'install',
      targetApp: 'com.quant.wallet',
      detail: 'Install again',
    });
    expect(installTwo.approval).toBeUndefined();
    expect(installTwo.command.status).toBe('queued');

    // TTL expiry turns the approval into a hard denial.
    const purchase = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'purchase',
      targetApp: 'com.quant.wallet',
      detail: 'Buy the item',
    });
    expect(purchase.command.status).toBe('pending_approval');
    const expired = captureQuantAiError(() => {
      clock.advance(60_001);
      relay.decideApproval({
        tenantId: 't1',
        ownerId: 'u-alice',
        approvalId: purchase.approval!.approvalId,
        decision: 'approve',
      });
    });
    expect(expired.statusCode).toBe(410);
    expect(expired.code).toBe('APPROVAL_EXPIRED');
    expect(expired.message).not.toContain(purchase.approval!.signature);
    expect(relay.listApprovals('t1', 'u-alice', 'expired')).toHaveLength(1);
  });

  it('auto-pauses password/OTP/CAPTCHA screens into a human hand-off and resumes cleanly', () => {
    const clock = makeClock();
    const relay = new QuantiDeviceRelay({ now: clock.now, signingSecret: 'handoff-secret' });
    const device = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Pixel 9',
      alias: 'phone',
      platform: 'android',
      allowedApps: ['com.quant.bank', 'com.quant.mail'],
    });

    const seen: MuseRelayEvent[] = [];
    const unsubscribe = relay.subscribe('t1', 'u-alice', (event) => seen.push(event));

    relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1080,
      height: 2400,
      activeApp: 'com.quant.bank',
      tree: [
        {
          id: 'field-password',
          text: 'hunter2',
          contentDesc: 'Password',
          bounds: BOUNDS,
          editable: true,
          isPassword: true,
        },
      ],
    });

    const paused = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      chatId: 'chat-bank',
      kind: 'type',
      targetApp: 'com.quant.bank',
      detail: 'Enter the account credentials',
      params: { text: 'hunter2' },
      sensitiveHint: false,
    });
    expect(paused.command.status).toBe('handoff_waiting_user');
    expect(paused.command.handoffId).toBeDefined();
    expect(paused.handoff?.status).toBe('waiting_user');
    expect(paused.handoff?.detectedLabel).toBe('password field');
    expect(paused.handoff?.detectedLabel).not.toContain('hunter2');
    expect(JSON.stringify(seen)).not.toContain('hunter2');
    expect(seen.some((event) => event.type === 'handoff.required')).toBe(true);
    expect(relay.listDevices('t1', 'u-alice')[0]?.status).toBe('handoff_waiting_user');

    // Paused commands are never leased to the companion.
    expect(relay.pollQueuedCommands('t1', 'u-alice', device.deviceId)).toHaveLength(0);

    clock.advance(500);
    const resumed = relay.resumeHandoff({
      tenantId: 't1',
      ownerId: 'u-alice',
      handoffId: paused.handoff!.handoffId,
    });
    expect(resumed.handoff.status).toBe('resumed');
    expect(resumed.command.status).toBe('queued');
    expect(relay.listDevices('t1', 'u-alice')[0]?.status).toBe('online');

    const leased = relay.pollQueuedCommands('t1', 'u-alice', device.deviceId);
    expect(leased).toHaveLength(1);
    expect(leased[0]?.status).toBe('running');
    const completed = relay.reportCommandResult({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      commandId: leased[0]!.commandId,
      ok: true,
      result: { typed: true },
    });
    expect(completed.status).toBe('completed');

    const doubleResume = captureQuantAiError(() =>
      relay.resumeHandoff({
        tenantId: 't1',
        ownerId: 'u-alice',
        handoffId: paused.handoff!.handoffId,
      }),
    );
    expect(doubleResume.statusCode).toBe(409);

    // Explicit sensitive hint pauses even on a clean screen.
    relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1080,
      height: 2400,
      activeApp: 'com.quant.bank',
      tree: [{ id: 'plain', text: 'Inbox', bounds: BOUNDS }],
    });
    const hinted = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'tap',
      targetApp: 'com.quant.bank',
      detail: 'Tap the transfer button',
      sensitiveHint: true,
    });
    expect(hinted.command.status).toBe('handoff_waiting_user');
    expect(hinted.handoff?.detectedLabel).toBe('sensitive input');

    // OTP detection.
    relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1080,
      height: 2400,
      activeApp: 'com.quant.bank',
      tree: [
        {
          id: 'otp-field',
          contentDesc: 'Enter verification code',
          bounds: BOUNDS,
          editable: true,
        },
      ],
    });
    const otp = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'type',
      targetApp: 'com.quant.bank',
      detail: 'Enter the one-time code',
    });
    expect(otp.command.status).toBe('handoff_waiting_user');
    expect(otp.handoff?.detectedLabel).toBe('one-time code field');

    // CAPTCHA detection.
    relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1080,
      height: 2400,
      activeApp: 'com.quant.bank',
      tree: [{ id: 'captcha', text: 'CAPTCHA challenge', bounds: BOUNDS }],
    });
    const captcha = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'tap',
      targetApp: 'com.quant.bank',
      detail: 'Tap the challenge',
    });
    expect(captcha.command.status).toBe('handoff_waiting_user');
    expect(captcha.handoff?.detectedLabel).toBe('captcha challenge');

    // Cancel path.
    const toCancel = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'tap',
      targetApp: 'com.quant.bank',
      detail: 'Tap something sensitive',
      sensitiveHint: true,
    });
    const cancelled = relay.resumeHandoff({
      tenantId: 't1',
      ownerId: 'u-alice',
      handoffId: toCancel.handoff!.handoffId,
      action: 'cancel',
    });
    expect(cancelled.handoff.status).toBe('cancelled');
    expect(cancelled.command.status).toBe('denied');

    expect(relay.listHandoffs('t1', 'u-alice')).toHaveLength(5);
    unsubscribe();
  });

  it('redacts password/OTP frame nodes and sensitive command payloads server-side', () => {
    const relay = new QuantiDeviceRelay({ signingSecret: 'redact-secret' });
    const device = relay.pairDevice({
      tenantId: 't1',
      ownerId: 'u-alice',
      name: 'Studio PC',
      alias: 'pc',
      platform: 'desktop',
    });

    const frame = relay.updateFrame({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      width: 1440,
      height: 900,
      activeApp: 'com.quant.bank',
      tree: [
        {
          id: 'field-password',
          text: 'hunter2',
          contentDesc: 'Password',
          bounds: BOUNDS,
          editable: true,
          isPassword: true,
        },
        {
          id: 'otp_input',
          text: '123456',
          contentDesc: 'Enter verification code',
          bounds: BOUNDS,
          editable: true,
        },
        { id: 'plain', text: 'Inbox', bounds: BOUNDS },
      ],
    });

    expect(frame.tree[0]).toMatchObject({ text: '', contentDesc: '', sensitive: true });
    expect(frame.tree[1]).toMatchObject({ text: '', contentDesc: '', sensitive: true });
    expect(frame.tree[2]?.text).toBe('Inbox');

    const stored = relay.listDevices('t1', 'u-alice')[0]?.latestFrame?.tree ?? [];
    expect(JSON.stringify(stored)).not.toContain('hunter2');
    expect(JSON.stringify(stored)).not.toContain('123456');

    const dispatched = relay.dispatchCommand({
      tenantId: 't1',
      ownerId: 'u-alice',
      deviceId: device.deviceId,
      kind: 'type',
      targetApp: 'com.quant.bank',
      detail: 'Enter password hunter2',
      params: {
        text: 'hunter2',
        password: 'hunter2',
        otp: '123456',
        value: 'hunter2',
        keep: 'safe',
      },
    });
    expect(dispatched.command.status).toBe('handoff_waiting_user');
    expect(dispatched.command.detail).toBe('[REDACTED: sensitive input — handed off to user]');
    expect(dispatched.command.params).toBeUndefined();
    expect(JSON.stringify(relay.listCommands('t1', 'u-alice'))).not.toContain('hunter2');
    expect(JSON.stringify(relay.getRecentEvents('t1', 'u-alice'))).not.toContain('hunter2');
  });

  it('enforces per-owner paired-device and command-history bounds', () => {
    const relay = new QuantiDeviceRelay({ signingSecret: 'bounds-secret' });

    for (let index = 0; index < 25; index += 1) {
      relay.pairDevice({
        tenantId: 't1',
        ownerId: 'u-alice',
        name: `Studio PC ${index}`,
        alias: `pc-${index}`,
        platform: 'desktop',
      });
    }
    const overflow = captureQuantAiError(() =>
      relay.pairDevice({
        tenantId: 't1',
        ownerId: 'u-alice',
        name: 'One too many',
        alias: 'pc-overflow',
        platform: 'desktop',
      }),
    );
    expect(overflow.statusCode).toBe(400);
    expect(overflow.code).toBe('INVALID_REQUEST');
    expect(relay.listDevices('t1', 'u-alice')).toHaveLength(25);

    const device = relay.listDevices('t1', 'u-alice')[0]!;
    for (let index = 0; index < 505; index += 1) {
      relay.dispatchCommand({
        tenantId: 't1',
        ownerId: 'u-alice',
        deviceId: device.deviceId,
        kind: 'read_tree',
        targetApp: '',
        detail: `read ${index}`,
      });
    }
    expect(relay.listCommands('t1', 'u-alice').length).toBeLessThanOrEqual(500);
    expect(relay.getRecentEvents('t1', 'u-alice', 500)).toHaveLength(500);
  });

  it('isolates devices, commands, approvals, hand-offs, and SSE streams across tenants', () => {
    const clock = makeClock();
    const relay = new QuantiDeviceRelay({ now: clock.now, signingSecret: 'isolation-secret' });

    const tenantADevice = relay.pairDevice({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      name: 'Alice PC',
      alias: 'pc',
      platform: 'desktop',
    });
    const tenantBDevice = relay.pairDevice({
      tenantId: 'tenant-b',
      ownerId: 'owner-b',
      name: 'Bob Browser',
      alias: 'browser',
      platform: 'browser',
    });

    expect(relay.listDevices('tenant-b', 'owner-b').map((device) => device.deviceId)).toEqual([
      tenantBDevice.deviceId,
    ]);
    expect(relay.resolveDeviceByAlias('tenant-b', 'owner-b', 'pc')).toBeNull();

    const frameDenied = captureQuantAiError(() =>
      relay.updateFrame({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        deviceId: tenantADevice.deviceId,
        width: 100,
        height: 100,
        activeApp: 'com.b',
      }),
    );
    expect(frameDenied.statusCode).toBe(403);
    expect(frameDenied.code).toBe('FORBIDDEN');

    const dispatchDenied = captureQuantAiError(() =>
      relay.dispatchCommand({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        deviceId: tenantADevice.deviceId,
        kind: 'tap',
        targetApp: 'com.b',
        detail: 'tap',
      }),
    );
    expect(dispatchDenied.statusCode).toBe(403);
    expect(dispatchDenied.code).toBe('FORBIDDEN');

    // Tenant A produces a command, an approval, and a hand-off.
    const safeCommand = relay.dispatchCommand({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      kind: 'screenshot',
      targetApp: 'com.a',
      detail: 'capture',
    });
    const approvalCommand = relay.dispatchCommand({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      chatId: 'chat-a',
      kind: 'send',
      targetApp: 'com.a',
      detail: 'send the message',
    });
    expect(approvalCommand.command.status).toBe('pending_approval');

    relay.updateFrame({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      width: 1440,
      height: 900,
      activeApp: 'com.a',
      tree: [{ id: 'pw', isPassword: true, bounds: BOUNDS }],
    });
    const handoffCommand = relay.dispatchCommand({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      kind: 'tap',
      targetApp: 'com.a',
      detail: 'tap password field',
    });
    expect(handoffCommand.command.status).toBe('handoff_waiting_user');

    // Tenant B sees none of A's records.
    expect(relay.listCommands('tenant-b', 'owner-b')).toHaveLength(0);
    expect(relay.listApprovals('tenant-b', 'owner-b')).toHaveLength(0);
    expect(relay.listHandoffs('tenant-b', 'owner-b')).toHaveLength(0);
    const bEvents = relay.getRecentEvents('tenant-b', 'owner-b');
    expect(bEvents.every((event) => event.tenantId === 'tenant-b')).toBe(true);
    expect(bEvents.map((event) => event.type)).not.toContain('command.pending_approval');
    expect(bEvents.map((event) => event.type)).not.toContain('handoff.required');

    // Tenant B cannot mutate A's approvals, hand-offs, devices, or results.
    const approveDenied = captureQuantAiError(() =>
      relay.decideApproval({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        approvalId: approvalCommand.approval!.approvalId,
        decision: 'approve',
      }),
    );
    expect(approveDenied.statusCode).toBe(403);
    expect(approveDenied.code).toBe('FORBIDDEN');

    const resumeDenied = captureQuantAiError(() =>
      relay.resumeHandoff({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        handoffId: handoffCommand.handoff!.handoffId,
      }),
    );
    expect(resumeDenied.statusCode).toBe(403);
    expect(resumeDenied.code).toBe('FORBIDDEN');

    const pollDenied = captureQuantAiError(() =>
      relay.pollQueuedCommands('tenant-b', 'owner-b', tenantADevice.deviceId),
    );
    expect(pollDenied.statusCode).toBe(403);

    const resultDenied = captureQuantAiError(() =>
      relay.reportCommandResult({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        deviceId: tenantADevice.deviceId,
        commandId: safeCommand.command.commandId,
        ok: true,
      }),
    );
    expect(resultDenied.statusCode).toBe(403);

    const heartbeatDenied = captureQuantAiError(() =>
      relay.heartbeat({
        tenantId: 'tenant-b',
        ownerId: 'owner-b',
        deviceId: tenantADevice.deviceId,
      }),
    );
    expect(heartbeatDenied.statusCode).toBe(403);

    // Clear the sensitive screen so subsequent reads are not paused.
    relay.updateFrame({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      width: 1440,
      height: 900,
      activeApp: 'com.a',
      tree: [{ id: 'dashboard', text: 'Dashboard', bounds: BOUNDS }],
    });

    // SSE streams are tenant-scoped.
    const seenA: MuseRelayEvent[] = [];
    const seenB: MuseRelayEvent[] = [];
    const offA = relay.subscribe('tenant-a', 'owner-a', (event) => seenA.push(event));
    const offB = relay.subscribe('tenant-b', 'owner-b', (event) => seenB.push(event));

    clock.advance(10);
    relay.dispatchCommand({
      tenantId: 'tenant-a',
      ownerId: 'owner-a',
      deviceId: tenantADevice.deviceId,
      kind: 'read_tree',
      targetApp: 'com.a',
      detail: 'read the tree',
    });
    expect(seenA.some((event) => event.type === 'command.queued')).toBe(true);
    expect(seenB).toHaveLength(0);

    relay.dispatchCommand({
      tenantId: 'tenant-b',
      ownerId: 'owner-b',
      deviceId: tenantBDevice.deviceId,
      kind: 'screenshot',
      targetApp: 'com.b',
      detail: 'capture b',
    });
    expect(seenB.every((event) => event.tenantId === 'tenant-b')).toBe(true);
    expect(seenA.filter((event) => event.type === 'command.queued')).toHaveLength(1);

    offA();
    offB();

    // Recent-event retrieval is bounded per tenant.
    clock.advance(1);
    for (let index = 0; index < 5; index += 1) {
      relay.dispatchCommand({
        tenantId: 'tenant-a',
        ownerId: 'owner-a',
        deviceId: tenantADevice.deviceId,
        kind: 'read_tree',
        targetApp: 'com.a',
        detail: `read the tree ${index}`,
      });
    }
    const recent = relay.getRecentEvents('tenant-a', 'owner-a', 3);
    expect(recent).toHaveLength(3);
    expect(recent[recent.length - 1]?.type).toBe('command.queued');
    expect(recent.every((event) => event.tenantId === 'tenant-a')).toBe(true);
  });

  it('detects sensitive nodes by id alone, redacts id/text/contentDesc, and drops all params on sensitive commands', () => {
    const clock = makeClock();
    const relay = new QuantiDeviceRelay({ now: clock.now, signingSecret: 'test-secret-p1-1' });
    const phone = relay.pairDevice({
      tenantId: 't-sec',
      ownerId: 'u-sec',
      name: 'Pixel Sec',
      alias: 'phone',
      platform: 'android',
      allowedApps: ['com.quant.bank'],
    });

    const frame = relay.updateFrame({
      tenantId: 't-sec',
      ownerId: 'u-sec',
      deviceId: phone.deviceId,
      width: 1080,
      height: 2400,
      activeApp: 'com.quant.bank',
      tree: [
        { id: 'com.quant.bank:id/otp_input', text: '482913', contentDesc: 'digits', bounds: BOUNDS },
      ],
    });
    expect(frame.tree[0]?.sensitive).toBe(true);
    expect(frame.tree[0]?.id).toBe('redacted-sensitive');
    expect(frame.tree[0]?.text).toBe('');
    expect(frame.tree[0]?.contentDesc).toBe('');

    const dispatched = relay.dispatchCommand({
      tenantId: 't-sec',
      ownerId: 'u-sec',
      deviceId: phone.deviceId,
      kind: 'pay',
      targetApp: 'com.quant.bank',
      detail: 'Submit 482913 with CVV 999',
      params: { cvv: '999', pin: '1234', cardNumber: '4111-1111' },
    });
    expect(dispatched.command.status).toBe('handoff_waiting_user');
    expect(dispatched.command.detail).not.toContain('482913');
    expect(dispatched.command.detail).not.toContain('999');
    expect(dispatched.command.params).toBeUndefined();
    const stored = relay.listCommands('t-sec', 'u-sec', phone.deviceId);
    expect(JSON.stringify(stored)).not.toContain('482913');
    expect(JSON.stringify(stored)).not.toContain('999');
    expect(JSON.stringify(stored)).not.toContain('4111-1111');
  });
});
