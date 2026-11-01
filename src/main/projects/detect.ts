import { promises as fs } from 'node:fs';
import path from 'node:path';

export interface Detection {
  technologies: string[];
  buildCommands: string[];
  testCommands: string[];
  manifests: string[];
  entryPoints: string[];
  packageManager: 'npm' | 'pnpm' | 'yarn' | null;
  description: string | null;
}

async function readIf(file: string): Promise<string | null> {
  try {
    return await fs.readFile(file, 'utf8');
  } catch {
    return null;
  }
}

async function existsAny(dir: string, names: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const n of names) {
    try {
      await fs.access(path.join(dir, n));
      out.push(n);
    } catch {
      /* missing */
    }
  }
  return out;
}

/** Detect technologies and conventional build/test commands from manifest files at the project root. */
export async function detectProject(dir: string): Promise<Detection> {
  const tech = new Set<string>();
  const build: string[] = [];
  const test: string[] = [];
  const manifests: string[] = [];
  let description: string | null = null;
  let packageManager: Detection['packageManager'] = null;
  let names: string[] = [];
  try {
    names = await fs.readdir(dir);
  } catch {
    /* unreadable */
  }

  const pkgText = await readIf(path.join(dir, 'package.json'));
  if (pkgText) {
    manifests.push('package.json');
    tech.add('Node.js');
    packageManager = names.includes('pnpm-lock.yaml') ? 'pnpm' : names.includes('yarn.lock') ? 'yarn' : 'npm';
    try {
      const pkg = JSON.parse(pkgText) as { description?: string; scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      description = pkg.description ?? null;
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      if (deps.typescript || names.includes('tsconfig.json')) tech.add('TypeScript');
      for (const [dep, label] of [['react', 'React'], ['express', 'Express'], ['electron', 'Electron'], ['next', 'Next.js'], ['vue', 'Vue'], ['firebase', 'Firebase'], ['firebase-admin', 'Firebase'], ['@shopify/shopify-api', 'Shopify'], ['react-native', 'React Native'], ['vite', 'Vite'], ['vitest', 'Vitest'], ['jest', 'Jest']] as const) {
        if (deps[dep]) tech.add(label);
      }
      const run = packageManager === 'npm' ? 'npm run' : packageManager!;
      if (pkg.scripts?.build) build.push(`${run} build`);
      if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) test.push(`${packageManager} test`);
      if (pkg.scripts?.lint) test.push(`${run} lint`);
      if (pkg.scripts?.typecheck) test.push(`${run} typecheck`);
    } catch {
      /* invalid package.json */
    }
  }

  const pubspec = await readIf(path.join(dir, 'pubspec.yaml'));
  if (pubspec) {
    manifests.push('pubspec.yaml');
    const isFlutter = /\n\s*flutter:\s*\n\s*sdk:\s*flutter/.test(pubspec) || /^flutter:/m.test(pubspec);
    tech.add(isFlutter ? 'Flutter' : 'Dart');
    tech.add('Dart');
    description = description ?? /^description:\s*(.+)$/m.exec(pubspec)?.[1]?.trim() ?? null;
    if (isFlutter) {
      test.push('flutter analyze', 'flutter test');
      build.push('flutter build apk --debug');
    } else {
      test.push('dart analyze', 'dart test');
    }
  }

  const gradle = await existsAny(dir, ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts']);
  if (gradle.length) {
    manifests.push(...gradle);
    tech.add('Gradle');
    const text = (await readIf(path.join(dir, gradle.find((g) => g.startsWith('build')) ?? gradle[0]!))) ?? '';
    const appGradle = (await readIf(path.join(dir, 'app', 'build.gradle'))) ?? (await readIf(path.join(dir, 'app', 'build.gradle.kts'))) ?? '';
    if (/com\.android\.(application|library)|android\s*\{/.test(text + appGradle)) tech.add('Android');
    if (/kotlin/.test(text + appGradle) || gradle.some((g) => g.endsWith('.kts'))) tech.add('Kotlin');
    const gw = names.includes('gradlew') ? './gradlew' : 'gradle';
    build.push(tech.has('Android') ? `${gw} assembleDebug` : `${gw} build`);
    test.push(`${gw} test`);
  }

  if (names.includes('Podfile')) {
    manifests.push('Podfile');
    tech.add('CocoaPods');
    tech.add('iOS');
  }
  const xcode = names.filter((n) => n.endsWith('.xcworkspace') || n.endsWith('.xcodeproj'));
  if (xcode.length) {
    manifests.push(...xcode);
    tech.add('Xcode');
    tech.add('iOS');
    tech.add('Swift');
    const ws = xcode.find((n) => n.endsWith('.xcworkspace'));
    build.push(ws ? `xcodebuild -workspace ${ws} -list` : `xcodebuild -project ${xcode[0]} -list`);
  }
  if (names.includes('Package.swift')) {
    manifests.push('Package.swift');
    tech.add('Swift');
    tech.add('Swift Package Manager');
    build.push('swift build');
    test.push('swift test');
  }
  if (names.some((n) => n.endsWith('.podspec'))) {
    manifests.push(...names.filter((n) => n.endsWith('.podspec')));
    tech.add('CocoaPods');
  }
  if (names.includes('firebase.json')) tech.add('Firebase');
  if (names.includes('Cargo.toml')) {
    manifests.push('Cargo.toml');
    tech.add('Rust');
    build.push('cargo build');
    test.push('cargo test');
  }
  if (names.includes('go.mod')) {
    manifests.push('go.mod');
    tech.add('Go');
    build.push('go build ./...');
    test.push('go test ./...');
  }
  if (names.includes('pyproject.toml') || names.includes('requirements.txt')) {
    manifests.push(...names.filter((n) => n === 'pyproject.toml' || n === 'requirements.txt'));
    tech.add('Python');
    test.push('pytest');
  }

  const entryCandidates = ['lib/main.dart', 'src/index.ts', 'src/main.ts', 'src/main.tsx', 'src/App.tsx', 'index.js', 'server.js', 'app.js', 'src/server.ts', 'app/src/main/AndroidManifest.xml', 'Sources', 'main.go', 'src/main.rs'];
  const entryPoints = await existsAny(dir, entryCandidates);

  return { technologies: [...tech], buildCommands: build, testCommands: test, manifests, entryPoints, packageManager, description };
}
