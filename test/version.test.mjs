import test from "node:test";
import assert from "node:assert/strict";
import { isValidVersion, nextVersion, readVersionFiles, versionErrors } from "../scripts/version.mjs";

const files = (manifest, packageJson, lock, lockRoot) => ({
  manifest: { version: manifest },
  packageJson: { version: packageJson },
  packageLock: { version: lock, packages: { "": { version: lockRoot } } }
});

test("manifest.json、package.json、package-lock.jsonのバージョン番号が一致する", async () => {
  assert.deepEqual(versionErrors(await readVersionFiles()), []);
});

test("バージョン番号の不一致をファイル名と値つきで検出する", () => {
  assert.deepEqual(versionErrors(files("0.1.1", "0.1.1", "0.1.1", "0.1.1")), []);
  assert.deepEqual(versionErrors(files("0.1.1", "0.1.0", "0.1.1", "0.1.1")), [
    'package.json の version ("0.1.0") が manifest.json の version ("0.1.1") と一致しません'
  ]);
  assert.deepEqual(versionErrors(files("0.1.1", "0.1.1", "0.1.1", "0.2.0")), [
    'package-lock.json の packages[""].version ("0.2.0") が manifest.json の version ("0.1.1") と一致しません'
  ]);
});

test("Chromeのmanifestに適合しないバージョン形式を検出する", () => {
  for (const version of ["0.1", "01.0.0", "1.0.0-beta", "1.0.65536", "", undefined]) {
    assert.equal(isValidVersion(version), false, String(version));
  }
  assert.equal(isValidVersion("65535.0.0"), true);
  assert.match(versionErrors(files("1.0.0-beta", "1.0.0-beta", "1.0.0-beta", "1.0.0-beta"))[0],
    /^manifest\.json の version が不正な形式です: "1\.0\.0-beta"$/);
});

test("パッチ、マイナー、メジャーと明示した値で次のバージョンを決める", () => {
  assert.equal(nextVersion("0.1.0", "patch"), "0.1.1");
  assert.equal(nextVersion("0.1.9", "minor"), "0.2.0");
  assert.equal(nextVersion("0.9.3", "major"), "1.0.0");
  assert.equal(nextVersion("0.1.0", "2.3.4"), "2.3.4");
  assert.throws(() => nextVersion("0.1.0", "next"));
});
