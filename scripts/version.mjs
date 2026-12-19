import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const rootUrl = new URL("..", import.meta.url);
const VERSION_PATTERN = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// manifestは最上位の "version" だけを書き換え、配列の改行などの書式を保つ
const MANIFEST_VERSION_LINE = /^( {2}"version": )"[^"]*"/m;

export function isValidVersion(version) {
  const match = VERSION_PATTERN.exec(version ?? "");
  // Chromeのmanifestは各数値を0から65535の範囲に制限している
  return Boolean(match) && match.slice(1).every((part) => Number(part) <= 65535);
}

export function versionEntries({ manifest, packageJson, packageLock }) {
  return [
    { file: "manifest.json", key: "version", value: manifest.version },
    { file: "package.json", key: "version", value: packageJson.version },
    { file: "package-lock.json", key: "version", value: packageLock.version },
    { file: "package-lock.json", key: 'packages[""].version', value: packageLock.packages?.[""]?.version }
  ];
}

export function versionErrors(files) {
  const entries = versionEntries(files);
  const errors = entries
    .filter(({ value }) => !isValidVersion(value))
    .map(({ file, key, value }) => `${file} の ${key} が不正な形式です: ${JSON.stringify(value)}`);
  const expected = entries[0].value;
  for (const { file, key, value } of entries.slice(1)) {
    if (value !== expected) {
      errors.push(`${file} の ${key} (${JSON.stringify(value)}) が manifest.json の version (${JSON.stringify(expected)}) と一致しません`);
    }
  }
  return errors;
}

export function nextVersion(current, release) {
  if (isValidVersion(release)) return release;
  if (!isValidVersion(current)) throw new Error(`現在のバージョンが不正な形式です: ${current}`);
  const [major, minor, patch] = current.split(".").map(Number);
  if (release === "major") return `${major + 1}.0.0`;
  if (release === "minor") return `${major}.${minor + 1}.0`;
  if (release === "patch") return `${major}.${minor}.${patch + 1}`;
  throw new Error(`patch、minor、major、または x.y.z 形式を指定してください: ${release}`);
}

async function readText(name) {
  return readFile(new URL(name, rootUrl), "utf8");
}

export async function readVersionFiles() {
  const [manifest, packageJson, packageLock] = await Promise.all(
    ["manifest.json", "package.json", "package-lock.json"].map(async (name) => JSON.parse(await readText(name)))
  );
  return { manifest, packageJson, packageLock };
}

async function setVersion(release) {
  const files = await readVersionFiles();
  const errors = versionErrors(files).filter((error) => !error.includes("一致しません"));
  if (errors.length && !isValidVersion(release)) throw new Error(errors.join("\n"));
  const version = nextVersion(files.manifest.version, release);

  const manifestText = await readText("manifest.json");
  if (!MANIFEST_VERSION_LINE.test(manifestText)) throw new Error("manifest.json の version が見つかりません");
  const updatedManifest = manifestText.replace(MANIFEST_VERSION_LINE, `$1"${version}"`);

  const packageJson = { ...files.packageJson, version };
  const packageLock = {
    ...files.packageLock,
    version,
    packages: { ...files.packageLock.packages, "": { ...files.packageLock.packages[""], version } }
  };
  const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

  await writeFile(new URL("manifest.json", rootUrl), updatedManifest);
  await writeFile(new URL("package.json", rootUrl), json(packageJson));
  await writeFile(new URL("package-lock.json", rootUrl), json(packageLock));

  const remaining = versionErrors(await readVersionFiles());
  if (remaining.length) throw new Error(remaining.join("\n"));
  return version;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const release = process.argv[2];
  if (!release) {
    console.error("使い方: npm run version:set -- <patch|minor|major|x.y.z>");
    process.exit(1);
  }
  try {
    console.log(await setVersion(release));
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
