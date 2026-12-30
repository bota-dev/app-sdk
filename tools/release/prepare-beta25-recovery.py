#!/usr/bin/env python3
"""Read the six beta.25 channels and build the input to a fresh repair review."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import zipfile

REPO = "bota-dev/app-sdk"
VERSION = "2.0.0-beta.25"
TAG = "v" + VERSION
SOURCE = "7b103f0ef269618ca989b804336cdc0013fbe696"
TAG_OBJECT = "3fd9d8568251d207bc6c1fde97e954b4bd29e248"
CI = 49257121075
RELEASE = 49268946542
INVENTORY = "1b78514405b5cbb7c223b6a88b12f2f46f9a944cae5e47e9595d7ed3368a054d"
CENTRAL = "dc91e4743043fdec64b7bc648a598f8cf967dfb50d2582b02fce979d4d5596fe"
FLUTTER_ARTIFACT = 16751077446
FLUTTER_ZIP = "fa376d0195fa1d7a2536a86c75eece1e2435d1043abc3c7936948ff7a6f2270c"
PODSPEC = "bc49bbd1280966cf21de58c44e05a7c4bc3ee305b6f04649d9fd4506b8822bee"
ASSETS = f"https://github.com/{REPO}/releases/download/{TAG}/"
SPEC_PATH = f"Specs/BotaAppSDK/{VERSION}/BotaAppSDK.podspec.json"
PUB = "https://pub.dev/api/packages/bota_app_sdk"
HERE = Path(__file__).resolve().parent


def require(condition, message):
    if not condition:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check(data, expected, label):
    require(digest(data) == expected, f"{label}: SHA-256 mismatch")
    return data


def github(path, *, binary=False):
    raw = subprocess.check_output(["gh", "api", f"repos/{REPO}/{path}"], timeout=90)
    return raw if binary else json.loads(raw)


def download(url, *, optional=False, byte_range=None):
    # Public GETs carry no credentials. Inspect the final response code so a
    # connection error or registry outage cannot be mistaken for a missing package.
    with tempfile.NamedTemporaryFile() as body:
        range_option = ["--range", f"{byte_range[0]}-{byte_range[1]}"] if byte_range else []
        status = subprocess.check_output([
            "curl", "--silent", "--show-error", "--location", "--proto", "=https", "--proto-redir", "=https",
            "--retry", "2", "--retry-all-errors", "--connect-timeout", "10", "--max-time", "150", "--max-filesize", "50000000",
            "--output", body.name, "--write-out", "%{http_code}", *range_option, url,
        ], timeout=480)
        if status == b"404" and optional:
            return None
        require(status == (b"206" if byte_range else b"200"), f"{url}: unexpected HTTP {status!r}")
        return body.read()


def apple_archive(url, size):
    # Large release assets can time out mid-transfer. Retry a bounded part
    # independently and check the digest of the complete ordered result.
    block = 2 * 1024 * 1024
    def part(start):
        end = min(start + block, size) - 1
        data = download(url, byte_range=(start, end))
        require(len(data) == end - start + 1, "incomplete GitHub Release byte range")
        return data
    with ThreadPoolExecutor(max_workers=6) as pool:
        return b"".join(pool.map(part, range(0, size, block)))


def check_run(run, number, workflow, branch, attempt):
    require(run["id"] == number and run["run_attempt"] == attempt and run["event"] == "push"
            and run["repository"]["full_name"] == REPO and run["head_repository"]["full_name"] == REPO
            and run["head_sha"] == SOURCE and run["head_branch"] == branch
            and run["path"] == ".github/workflows/" + workflow
            and (run["status"], run["conclusion"]) == ("completed", "success"),
            f"{workflow}: original run identity changed")


def check_origin():
    ref = github("git/ref/tags/" + TAG)["object"]
    require((ref["type"], ref["sha"]) == ("tag", TAG_OBJECT), "annotated tag moved")
    tag = github("git/tags/" + TAG_OBJECT)
    require(tag["tag"] == TAG and (tag["object"]["type"], tag["object"]["sha"]) == ("commit", SOURCE),
            "tag source changed")
    lines = tag["message"].splitlines()
    for key, expected in [("Source-Revision", SOURCE), ("Candidate-Run-ID", str(CI)),
                          ("Candidate-Inventory-SHA256", INVENTORY)]:
        require([s for s in lines if s.startswith(key + ":")] == [key + ": " + expected], key)
    check_run(github(f"actions/runs/{CI}/attempts/1"), CI, "ci.yml", "main", 1)
    check_run(github(f"actions/runs/{RELEASE}/attempts/3"), RELEASE, "release.yml", TAG, 3)
    meta = github(f"actions/artifacts/{FLUTTER_ARTIFACT}")
    require((meta["id"], meta["name"], meta["digest"], meta["expired"]) ==
            (FLUTTER_ARTIFACT, "flutter-release-" + TAG, "sha256:" + FLUTTER_ZIP, False)
            and meta["workflow_run"]["id"] == RELEASE and meta["workflow_run"]["head_sha"] == SOURCE,
            "original Flutter artifact unavailable or changed")


def check_central(files):
    manifest = json.loads(check(download(ASSETS + "central-bundle-files.json"), CENTRAL, "Central inventory"))
    require((manifest["sourceRevision"], manifest["version"], manifest["coordinate"]) ==
            (SOURCE, VERSION, "dev.bota:bota-app-sdk"), "Central inventory identity")
    def verify(row):
        path = row["path"]
        if row["role"] == "primary":
            require(files["android-release/" + path.split("/")[-1]]["sha256"] == row["sha256"],
                    "Central primary differs from the CI inventory")
        data = download("https://repo.maven.apache.org/maven2/" + path)
        require(len(data) == row["byteLength"], path + ": length mismatch")
        check(data, row["sha256"], path)
    with ThreadPoolExecutor(max_workers=5) as workers:
        list(workers.map(verify, manifest["files"]))


def check_flutter(files):
    data = check(github(f"actions/artifacts/{FLUTTER_ARTIFACT}/zip", binary=True), FLUTTER_ZIP, "Flutter artifact")
    expected = {name.split("/", 1)[1]: row for name, row in files.items() if name.startswith("flutter-release/")}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        require(sorted(archive.namelist()) == sorted(expected), "Flutter artifact members differ")
        for name, row in expected.items():
            check(archive.read(name), row["sha256"], name)
            require(archive.getinfo(name).file_size == row["byteLength"], name + ": length mismatch")
        inventory = archive.read("package-inventory.json")
        candidate = archive.read(f"bota_app_sdk-{VERSION}.tar.gz")
    versions = json.loads(download(PUB))
    require(versions["name"] == "bota_app_sdk", "pub.dev package identity")
    present = any(v["version"] == VERSION for v in versions["versions"])
    metadata = download(PUB + "/versions/" + VERSION, optional=True)
    require(present == (metadata is not None), "pub.dev endpoints disagree on version visibility")
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        inventory_path = root / "package-inventory.json"
        inventory_path.write_bytes(inventory)
        archive_path = root / f"bota_app_sdk-{VERSION}.tar.gz"
        archive_path.write_bytes(candidate)
        cli = ["node", str(HERE.parent / "flutter/verify-publication.mjs")]
        args = ["--archive", str(archive_path), "--inventory", str(inventory_path)]
        subprocess.run(cli + ["verify-candidate"] + args, check=True)
        if present:
            meta = json.loads(metadata)
            url = f"https://pub.dev/api/archives/bota_app_sdk-{VERSION}.tar.gz"
            require(meta["version"] == VERSION and meta["archive_url"] == url, "pub.dev version or archive URL")
            public = check(download(url), meta["archive_sha256"], "pub.dev archive")
            archive_path.write_bytes(public)
            subprocess.run(cli + ["verify-public"] + args + ["--output", str(root / "public.json")], check=True)
    return present


def prepare():
    check_origin()
    inventory = json.loads(check(download(ASSETS + "release-candidate-files.json"), INVENTORY, "CI inventory"))
    require(inventory["sourceRevision"] == SOURCE and inventory["schemaVersion"] == 1, "CI source mismatch")
    files = {row["path"]: row for row in inventory["files"]}
    check_central(files)
    def artifact(key, url):
        row = files[key]
        data = apple_archive(url, row["byteLength"]) if key.startswith("apple-release/") else download(url)
        check(data, row["sha256"], key)
        require(len(data) == row["byteLength"], key + ": length mismatch")
    xc = "BotaDeviceSDKCore.xcframework.zip"
    manifest = download(f"https://raw.githubusercontent.com/{REPO}/{SOURCE}/Package.swift")
    require((ASSETS + xc).encode() in manifest and files["apple-release/" + xc]["sha256"].encode() in manifest,
            "SwiftPM source or checksum mismatch")
    artifact("apple-release/" + xc, ASSETS + xc)
    for package in ["react-native", "web"]:
        name = f"{package}-app-sdk-{VERSION}.tgz"
        artifact(f"{package}-release/bota.dev-{name}", f"https://registry.npmjs.org/@bota.dev/{package}-app-sdk/-/{name}")
    asset = "BotaAppSDK.cocoapods.zip"
    artifact("apple-release/" + asset, ASSETS + asset)
    # Pin one public main revision for both the directory and raw spec reads.
    revision = github("commits/main")["sha"]
    listing = github(f"contents/Specs/BotaAppSDK?ref={revision}")
    require(any(entry["name"] == "2.0.0-beta.22" and entry["type"] == "dir" for entry in listing),
            "official Specs index unavailable")
    pod = download(f"https://raw.githubusercontent.com/{REPO}/{revision}/{SPEC_PATH}", optional=True)
    require(any(entry["name"] == VERSION for entry in listing) == (pod is not None), "Specs endpoints disagree")
    if pod is not None:
        check(pod, PODSPEC, "occupied CocoaPods spec")
    flutter = check_flutter(files)
    published = ["Maven Central", "SwiftPM", "React Native npm", "Web npm"]
    pending = []
    for name, present in [("CocoaPods", pod is not None), ("Flutter", flutter)]:
        (published if present else pending).append(name)
    return {"schemaVersion": 1, "operation": "prepare-beta25-recovery", "tag": TAG, "tagObject": TAG_OBJECT,
            "source": SOURCE, "ciRun": CI, "releaseRun": RELEASE, "releaseAttempt": 3, "inventorySha256": INVENTORY,
            "flutterArtifact": FLUTTER_ARTIFACT, "flutterArtifactSha256": FLUTTER_ZIP, "specsRevision": revision,
            "published": published, "pending": pending}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    result = prepare()
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print("Verified:", ", ".join(result["published"]))
    print("Pending:", ", ".join(result["pending"]) or "none")
