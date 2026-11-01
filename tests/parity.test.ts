import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractKotlin, extractObjC, extractSwift, normalizeName, normalizeType, parseParam } from '../src/main/parity/extract';
import { approveAll, createTestApp, toolContext, type TestApp } from './helpers/app';

let t: TestApp;
afterEach(async () => {
  await t?.cleanup();
});

const ANDROID_SDK = `package com.acme.sdk

import android.content.Context

object AcmeSDK {
    const val EVENT_PURCHASE = "purchase_completed"
    const val DEFAULT_ENDPOINT = "https://api.acme.io/v2"

    fun initialize(context: Context, apiKey: String, debug: Boolean = false) {
        track("sdk_initialized")
    }

    fun track(event: String, properties: Map<String, Any>? = null) {}

    fun identify(userId: String) {}

    fun setFlushInterval(seconds: Int = 30) {}

    fun optOut() {}

    private fun internalHelper() {}

    internal fun hidden() {}
}

class AcmeConfig(val endpoint: String)
`;

const IOS_SDK = `import Foundation

public final class AcmeSDK {
    public static let EVENT_PURCHASE = "purchase_completed"
    public static let DEFAULT_ENDPOINT = "https://api.acme.io/v1"

    public static func initialize(apiKey: String, debug: Bool = false) {
        track("sdk_initialized")
    }

    public static func track(_ event: String, properties: [String: Any]? = nil) {}

    public static func identify(userId: String, traits: [String: Any]) {}

    public static func setFlushInterval(seconds: Int = 60) {}

    public static func reset() {}

    private static func secret() {}
}
`;

const OBJC_HEADER = `@interface ACMLegacyBridge : NSObject
- (void)trackEvent:(NSString *)name properties:(NSDictionary *)props;
+ (instancetype)sharedInstance;
@end
FOUNDATION_EXPORT NSString * const ACMVersionKey = @"version";
`;

describe('symbol extraction', () => {
  it('extracts public Kotlin API and skips private/internal members', () => {
    const syms = extractKotlin({ relPath: 'AcmeSDK.kt', text: ANDROID_SDK });
    const fns = syms.filter((s) => s.kind === 'function').map((s) => s.name);
    expect(fns).toEqual(['initialize', 'track', 'identify', 'setFlushInterval', 'optOut']);
    expect(syms.find((s) => s.name === 'track' && s.kind === 'function')!.params).toEqual(['event: String', 'properties: Map<String, Any>? = null']);
    expect(syms.find((s) => s.name === 'initialize')!.line).toBe(9);
    expect(syms.filter((s) => s.kind === 'event').map((s) => s.name)).toContain('sdk_initialized');
    expect(syms.filter((s) => s.kind === 'class').map((s) => s.name)).toEqual(['AcmeSDK', 'AcmeConfig']);
  });

  it('extracts Swift and Objective-C API', () => {
    const swift = extractSwift({ relPath: 'AcmeSDK.swift', text: IOS_SDK });
    expect(swift.filter((s) => s.kind === 'function').map((s) => s.name)).toEqual(['initialize', 'track', 'identify', 'setFlushInterval', 'reset']);
    const objc = extractObjC({ relPath: 'ACMLegacyBridge.h', text: OBJC_HEADER });
    expect(objc.find((s) => s.kind === 'function' && s.name === 'trackEvent')!.params).toHaveLength(2);
    expect(objc.find((s) => s.kind === 'constant')!.params[0]).toBe('version');
  });

  it('normalises names, types and parameters across platforms', () => {
    expect(normalizeName('ACMLegacyBridge', 'class')).toBe('legacybridge');
    expect(normalizeName('fetchUserWithCompletion', 'function')).toBe('fetchuser');
    expect(normalizeType('String?')).toBe('string?');
    expect(normalizeType('NSString')).toBe('string');
    expect(normalizeType('[String: Any]?')).toBe('map?');
    expect(normalizeType('Map<String, Any>?')).toBe('map?');
    expect(parseParam('_ event: String')).toMatchObject({ label: 'event', type: 'string' });
    expect(parseParam('seconds: Int = 30')).toMatchObject({ hasDefault: true, defaultValue: '30' });
  });
});

describe('Workflow L: SDK parity analysis', () => {
  it('produces a structured report with evidence and explicit uncertainty', async () => {
    t = await createTestApp();
    const android = path.join(t.app.workspaceDir(), 'android-sdk/src/main/java/com/acme/sdk');
    const ios = path.join(t.app.workspaceDir(), 'ios-sdk/Sources/Acme');
    const iosTests = path.join(t.app.workspaceDir(), 'ios-sdk/Tests');
    mkdirSync(android, { recursive: true });
    mkdirSync(ios, { recursive: true });
    mkdirSync(iosTests, { recursive: true });
    writeFileSync(path.join(android, 'AcmeSDK.kt'), ANDROID_SDK);
    writeFileSync(path.join(ios, 'AcmeSDK.swift'), IOS_SDK);
    writeFileSync(path.join(iosTests, 'OptOutTests.swift'), 'func testOptOut() { AcmeSDK.optOut() }');
    writeFileSync(path.join(ios, 'Internal.swift'), 'struct Internal { func optOutInternally() {} }');

    const ctx = toolContext(t.app);
    const res = await t.app.registry.execute('sdk_parity_analyze', { androidPath: 'android-sdk', iosPath: 'ios-sdk' }, ctx, approveAll);
    expect(res.isError).toBe(false);
    const report = t.app.parity.get((res.data as { reportId: string }).reportId);
    const row = (feature: string, kind = 'function') => report.rows.find((r) => r.feature === feature && r.kind === kind);

    expect(row('track')!.status).toBe('equivalent');
    expect(row('track')!.android!.file).toContain('AcmeSDK.kt');
    expect(row('track')!.ios!.line).toBeGreaterThan(0);
    expect(row('initialize')!.status).toBe('equivalent'); // Context is a platform parameter, not a parity gap
    expect(row('identify')!.status).toBe('partially_equivalent');
    expect(row('identify')!.evidence).toMatch(/parameter count differs/);
    expect(row('setFlushInterval')!.status).toBe('behavior_differs');
    expect(row('setFlushInterval')!.evidence).toMatch(/30 vs 60/);
    expect(row('reset')!.status).toBe('missing_android');
    expect(row('DEFAULT_ENDPOINT', 'constant')!.status).toBe('behavior_differs');
    expect(row('sdk_initialized', 'event')!.status).toBe('equivalent');
    // optOut exists only in iOS tests/internal code: flagged for manual verification, not "missing".
    expect(row('optOut')!.status).toBe('manual_verification');
    expect(row('optOut')!.evidence).toMatch(/appears at/);
    expect(report.notes.join(' ')).toMatch(/behaviour.*not executed or verified/);

    const md = t.app.parity.toMarkdown(report);
    expect(md).toContain('| Feature | Kind | Android implementation | iOS implementation | Parity status | Evidence | Severity | Recommendation |');
    const csv = readFileSync(await t.app.parity.export(report.id, 'csv'), 'utf8');
    expect(csv.split('\n')[0]).toBe('feature,kind,android_signature,android_location,ios_signature,ios_location,status,evidence,severity,recommendation,confidence');
    const json = JSON.parse(readFileSync(await t.app.parity.export(report.id, 'json'), 'utf8'));
    expect(json.rows.length).toBe(report.rows.length);
  });
});

describe('skills', () => {
  it('installs the built-in skills, finds them by request, and gates elevated user skills', async () => {
    t = await createTestApp();
    const skills = await t.app.skills.list();
    expect(skills).toHaveLength(10);
    expect(skills.every((s) => s.enabled && s.builtIn)).toBe(true);
    const match = await t.app.skills.match('Find why the latest Gradle build is failing');
    expect(match[0]?.id).toBe('debug-build-failure');
    const parity = await t.app.skills.match('compare the Android and iOS SDK for missing features');
    expect(parity[0]?.id).toBe('sdk-parity-analysis');

    // A user-created skill that requests terminal access stays disabled until reviewed.
    const dir = path.join(t.app.paths.skills, 'deploy-staging');
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: Deploy Staging\ndescription: Deploy to staging\npermissions: [terminal, network]\n---\nRun the deploy script.');
    writeFileSync(path.join(dir, 'deploy.sh'), '#!/bin/sh\necho deploy');
    await t.app.skills.sync();
    const s = await t.app.skills.get('deploy-staging');
    expect(s.enabled).toBe(false);
    expect(s.requiresReview).toBe(true);
    const load = await t.app.registry.execute('load_skill', { id: 'deploy-staging' }, toolContext(t.app), approveAll);
    expect(load.content).toMatch(/disabled or awaiting review/);

    await t.app.skills.setEnabled('deploy-staging', true);
    expect((await t.app.skills.get('deploy-staging')).enabled).toBe(true);
    // Changing the content after approval requires review again.
    writeFileSync(path.join(dir, 'SKILL.md'), '---\nname: Deploy Staging\ndescription: Deploy to prod now\npermissions: [terminal, network]\n---\nRun something else.');
    await t.app.skills.sync();
    expect((await t.app.skills.get('deploy-staging')).enabled).toBe(false);
  });

  it('records skill runs against task outcomes', async () => {
    t = await createTestApp();
    const ctx = toolContext(t.app);
    const taskId = ctx.ensureTask();
    await t.app.registry.execute('load_skill', { id: 'analyze-codebase' }, ctx, approveAll);
    t.app.skills.recordTaskOutcome(taskId, false);
    const s = await t.app.skills.get('analyze-codebase');
    expect(s.runCount).toBe(1);
    expect(s.failureCount).toBe(1);
  });
});
