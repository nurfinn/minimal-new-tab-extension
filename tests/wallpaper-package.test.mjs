import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { buildChromeRelease } from '../scripts/build-chrome.mjs';
import { buildFirefoxRelease } from '../scripts/build-firefox.mjs';

for (const [platform, build] of Object.entries({ chrome: buildChromeRelease, firefox: buildFirefoxRelease })) {
  test(platform + ' ships just the approved lossless wallpaper, not its authoring PNG', async t => {
    const root = await mkdtemp(join(tmpdir(), 'wallpaper-release-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const outputDir = join(root, platform);
    await build({ outputDir, archivePath: join(root, platform + '.zip') });
    assert.deepEqual(await readdir(join(outputDir, 'images')), ['default-background.webp']);
    const image = await readFile(join(outputDir, 'images/default-background.webp'));
    assert.equal(image.toString('ascii', 8, 12), 'WEBP');
    assert.equal(createHash('sha256').update(image).digest('hex'), '74d70e590de472ca224b96c4f8010e906fa1ed33a5e65c1057418f1792e842c6');
    assert.ok(image.length < 380_000);
    const body = await readFile(join(outputDir, 'newtab.js'), 'utf8');
    assert.match(body, /value: "images\/default-background\.webp"/);
    assert.ok(!body.includes('images/default-background.png'));
  });
}
