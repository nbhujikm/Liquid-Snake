"""Validate a device build, including the exact bytes Sideloadly receives."""
import pathlib
import plistlib
import struct
import sys
import zipfile

def check(ipa, version):
    base = "Payload/LiquidSnake.app/"
    with zipfile.ZipFile(ipa) as archive:
        files = archive.namelist()
        assert len(set(files)) == len(files)
        assert archive.testzip() is None
        assert all((f == "Payload/" or f.startswith(base)) and ".." not in f.split("/") for f in files)
        assert not any(f.endswith((".mobileprovision", ".pem", ".p12")) or "_CodeSignature" in f for f in files)
        info = plistlib.loads(archive.read(base + "Info.plist"))
        assert info["CFBundleIdentifier"] == "com.nbhujikm.liquidsnake"
        assert info["OAuthBundleID"] == info["CFBundleIdentifier"]
        assert info["GIDClientID"].endswith(".apps.googleusercontent.com")
        assert info["CFBundleURLTypes"][0]["CFBundleURLSchemes"] == [".".join(reversed(info["GIDClientID"].split(".")))]
        extra = info["OAuthAdditionalClients"]
        assert extra and info["CFBundleIdentifier"] not in extra
        for bundle, client in extra.items():
            assert bundle.startswith(info["CFBundleIdentifier"] + ".")
            assert client != info["GIDClientID"] and client.endswith(".apps.googleusercontent.com")
            assert any(".".join(reversed(client.split("."))) in entry["CFBundleURLSchemes"]
                       for entry in info["CFBundleURLTypes"])
        assert len(info["SourceRevision"]) == 40
        assert info["CFBundleVersion"] == version
        assert info["CFBundleExecutable"] == "LiquidSnake"
        assert info["CFBundlePackageType"] == "APPL"
        assert info["CFBundleShortVersionString"] == "0.1.0"
        assert info["UIDeviceFamily"] == [1]
        assert info["UIBackgroundModes"] == ["audio"]
        scenes = info["UIApplicationSceneManifest"]
        assert not scenes["UIApplicationSupportsMultipleScenes"]
        config, = scenes["UISceneConfigurations"]["UIWindowSceneSessionRoleApplication"]
        assert config["UISceneDelegateClassName"] == "LiquidSnake.SceneDelegate"
        assert "UILaunchScreen" in info or "UILaunchStoryboardName" in info
        assert set(info["UISupportedInterfaceOrientations"]) == {
            "UIInterfaceOrientationPortrait", "UIInterfaceOrientationLandscapeLeft", "UIInterfaceOrientationLandscapeRight"
        }
        assert info["CFBundleSupportedPlatforms"] == ["iPhoneOS"]
        assert info.get("DTPlatformName") == "iphoneos", "Expected Xcode device metadata"
        assert info["DTSDKName"].startswith("iphoneos")
        assert info["CFBundleIcons"]["CFBundlePrimaryIcon"]["CFBundleIconFiles"]
        assert archive.getinfo(base + "Assets.car").file_size > 0
        assert any(f.startswith(base + "AppIcon") and f.endswith(".png") for f in files)
        assert not any(f.endswith(".html") for f in files)
        assert b"MIT License" in archive.read(base + "GoogleVideo-LICENSE.txt")
        executable = archive.getinfo(base + "LiquidSnake")
        assert executable.external_attr >> 16 & 0o111
        data = archive.read(executable)
        assert b"AVPlayerLayer" in data and b"YT.Player" not in data
        magic, arch, _, kind, count, size = struct.unpack_from("<6I", data)
        assert (magic, arch, kind) == (0xfeedfacf, 0x100000c, 2)
        offset = 32
        platforms = []
        for _ in range(count):
            cmd, length = struct.unpack_from("<II", data, offset)
            assert length >= 8 and offset + length <= len(data)
            assert cmd != 0x1d, "Unexpected code signature"
            if cmd == 0x32:
                platforms.append(struct.unpack_from("<I", data, offset + 8)[0])
            offset += length
        assert platforms == [2] and offset == size + 32
        assert b"@rpath/LiquidSnakeCore.framework" not in data
        print("iPhoneOS arm64", version, info["DTSDKName"], "unsigned", len(files), "entries")

if __name__ == "__main__":
    check(pathlib.Path(sys.argv[1]), sys.argv[2])
