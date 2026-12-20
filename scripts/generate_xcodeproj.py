#!/usr/bin/env python3
"""Generates MemeSniper.xcodeproj from the files on disk.

Run from the repository root after adding or removing Swift files:
    python3 scripts/generate_xcodeproj.py
(If you use XcodeGen, `xcodegen generate` with project.yml produces an equivalent project.)
"""
import hashlib
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = "MemeSniper"
TESTS = "MemeSniperTests"
BUNDLE_ID = "com.memesniper.app"
DEPLOYMENT = "17.0"


def oid(key):
    return hashlib.md5(key.encode()).hexdigest()[:24].upper()


def q(value):
    if isinstance(value, list):
        return "(" + "".join(f"\n\t\t\t\t{q(v)}," for v in value) + "\n\t\t\t)"
    s = str(value)
    if s and re.fullmatch(r"[A-Za-z0-9_$/.]+", s) and not s.startswith("$("):
        return s
    return '"' + s.replace("\\", "\\\\").replace('"', '\\"') + '"'


objects = {}


def add(key, isa, **fields):
    ident = oid(key)
    objects[ident] = (isa, fields)
    return ident


def scan(folder):
    """Returns (swift files, asset catalogs) under folder, relative to ROOT."""
    swift, assets = [], []
    for dirpath, dirnames, filenames in os.walk(os.path.join(ROOT, folder)):
        rel = os.path.relpath(dirpath, ROOT)
        for d in list(dirnames):
            if d.endswith(".xcassets"):
                assets.append(os.path.join(rel, d))
                dirnames.remove(d)
        swift += [os.path.join(rel, f) for f in filenames if f.endswith(".swift")]
    return sorted(swift), sorted(assets)


app_swift, app_assets = scan(APP)
test_swift, _ = scan(TESTS)

# --- File references and groups -------------------------------------------------
file_refs = {}
group_children = {}


def ensure_group(path):
    if path in group_children:
        return
    group_children[path] = []
    parent = os.path.dirname(path)
    if parent:
        ensure_group(parent)
        group_children[parent].append(("group", path))


for path in app_swift + app_assets + test_swift:
    ensure_group(os.path.dirname(path))
    name = os.path.basename(path)
    ftype = "folder.assetcatalog" if path.endswith(".xcassets") else "sourcecode.swift"
    file_refs[path] = add("ref:" + path, "PBXFileReference", lastKnownFileType=ftype, path=name, sourceTree="<group>")
    group_children[os.path.dirname(path)].append(("file", path))

app_product = add("product:app", "PBXFileReference", explicitFileType="wrapper.application", includeInIndex=0,
                  path=f"{APP}.app", sourceTree="BUILT_PRODUCTS_DIR")
test_product = add("product:tests", "PBXFileReference", explicitFileType="wrapper.cfbundle", includeInIndex=0,
                   path=f"{TESTS}.xctest", sourceTree="BUILT_PRODUCTS_DIR")

group_ids = {}
for path in sorted(group_children, key=lambda p: -p.count(os.sep)):
    children = []
    for kind, child in sorted(group_children[path], key=lambda c: (c[0] != "group", os.path.basename(c[1]).lower())):
        children.append(group_ids[child] if kind == "group" else file_refs[child])
    group_ids[path] = add("group:" + path, "PBXGroup", children=children, path=os.path.basename(path), sourceTree="<group>")

products_group = add("group:Products", "PBXGroup", children=[app_product, test_product], name="Products", sourceTree="<group>")
main_group = add("group:main", "PBXGroup", children=[group_ids[APP], group_ids[TESTS], products_group], sourceTree="<group>")

# --- Build phases -----------------------------------------------------------------


def build_files(target, paths):
    return [add(f"bf:{target}:{p}", "PBXBuildFile", fileRef=file_refs[p]) for p in paths]


app_sources = add("phase:app:sources", "PBXSourcesBuildPhase", buildActionMask=2147483647,
                  files=build_files("app", app_swift), runOnlyForDeploymentPostprocessing=0)
app_frameworks = add("phase:app:frameworks", "PBXFrameworksBuildPhase", buildActionMask=2147483647, files=[],
                     runOnlyForDeploymentPostprocessing=0)
app_resources = add("phase:app:resources", "PBXResourcesBuildPhase", buildActionMask=2147483647,
                    files=build_files("app", app_assets), runOnlyForDeploymentPostprocessing=0)
test_sources = add("phase:tests:sources", "PBXSourcesBuildPhase", buildActionMask=2147483647,
                   files=build_files("tests", test_swift), runOnlyForDeploymentPostprocessing=0)
test_frameworks = add("phase:tests:frameworks", "PBXFrameworksBuildPhase", buildActionMask=2147483647, files=[],
                      runOnlyForDeploymentPostprocessing=0)
test_resources = add("phase:tests:resources", "PBXResourcesBuildPhase", buildActionMask=2147483647, files=[],
                     runOnlyForDeploymentPostprocessing=0)

# --- Build settings ------------------------------------------------------------------
common = {
    "ALWAYS_SEARCH_USER_PATHS": "NO",
    "ASSETCATALOG_COMPILER_GENERATE_SWIFT_ASSET_SYMBOL_EXTENSIONS": "YES",
    "CLANG_ANALYZER_NONNULL": "YES",
    "CLANG_CXX_LANGUAGE_STANDARD": "gnu++20",
    "CLANG_ENABLE_MODULES": "YES",
    "CLANG_ENABLE_OBJC_ARC": "YES",
    "CLANG_ENABLE_OBJC_WEAK": "YES",
    "COPY_PHASE_STRIP": "NO",
    "ENABLE_STRICT_OBJC_MSGSEND": "YES",
    "ENABLE_USER_SCRIPT_SANDBOXING": "YES",
    "GCC_C_LANGUAGE_STANDARD": "gnu17",
    "GCC_NO_COMMON_BLOCKS": "YES",
    "IPHONEOS_DEPLOYMENT_TARGET": DEPLOYMENT,
    "LOCALIZATION_PREFERS_STRING_CATALOGS": "YES",
    "SDKROOT": "iphoneos",
    "SWIFT_VERSION": "5.0",
}
debug_only = {
    "DEBUG_INFORMATION_FORMAT": "dwarf",
    "ENABLE_TESTABILITY": "YES",
    "GCC_OPTIMIZATION_LEVEL": "0",
    "GCC_PREPROCESSOR_DEFINITIONS": ["DEBUG=1", "$(inherited)"],
    "MTL_ENABLE_DEBUG_INFO": "INCLUDE_SOURCE",
    "ONLY_ACTIVE_ARCH": "YES",
    "SWIFT_ACTIVE_COMPILATION_CONDITIONS": "DEBUG $(inherited)",
    "SWIFT_OPTIMIZATION_LEVEL": "-Onone",
}
release_only = {
    "DEBUG_INFORMATION_FORMAT": "dwarf-with-dsym",
    "ENABLE_NS_ASSERTIONS": "NO",
    "MTL_ENABLE_DEBUG_INFO": "NO",
    "SWIFT_COMPILATION_MODE": "wholemodule",
    "VALIDATE_PRODUCT": "YES",
}
app_settings = {
    "ASSETCATALOG_COMPILER_APPICON_NAME": "AppIcon",
    "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME": "AccentColor",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": "1",
    "ENABLE_PREVIEWS": "YES",
    "GENERATE_INFOPLIST_FILE": "YES",
    "INFOPLIST_KEY_CFBundleDisplayName": "MEME SNIPER",
    "INFOPLIST_KEY_LSApplicationCategoryType": "public.app-category.finance",
    "INFOPLIST_KEY_NSFaceIDUsageDescription": "Face ID protects your imported wallet key and confirms every real-money trade.",
    "INFOPLIST_KEY_UIApplicationSceneManifest_Generation": "YES",
    "INFOPLIST_KEY_UIApplicationSupportsIndirectInputEvents": "YES",
    "INFOPLIST_KEY_UILaunchScreen_Generation": "YES",
    "INFOPLIST_KEY_UIStatusBarStyle": "UIStatusBarStyleLightContent",
    "INFOPLIST_KEY_UISupportedInterfaceOrientations_iPhone": "UIInterfaceOrientationPortrait",
    "INFOPLIST_KEY_UIUserInterfaceStyle": "Dark",
    "LD_RUNPATH_SEARCH_PATHS": ["$(inherited)", "@executable_path/Frameworks"],
    "MARKETING_VERSION": "1.0",
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID,
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SUPPORTED_PLATFORMS": "iphoneos iphonesimulator",
    "SUPPORTS_MACCATALYST": "NO",
    "SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD": "NO",
    "SWIFT_EMIT_LOC_STRINGS": "YES",
    "TARGETED_DEVICE_FAMILY": "1",
}
test_settings = {
    "BUNDLE_LOADER": "$(TEST_HOST)",
    "CODE_SIGN_STYLE": "Automatic",
    "CURRENT_PROJECT_VERSION": "1",
    "GENERATE_INFOPLIST_FILE": "YES",
    "MARKETING_VERSION": "1.0",
    "PRODUCT_BUNDLE_IDENTIFIER": BUNDLE_ID + ".tests",
    "PRODUCT_NAME": "$(TARGET_NAME)",
    "SWIFT_EMIT_LOC_STRINGS": "NO",
    "TARGETED_DEVICE_FAMILY": "1",
    "TEST_HOST": f"$(BUILT_PRODUCTS_DIR)/{APP}.app/$(BUNDLE_EXECUTABLE_FOLDER_PATH)/{APP}",
}


def config_list(name, debug, release):
    d = add(f"cfg:{name}:Debug", "XCBuildConfiguration", buildSettings=debug, name="Debug")
    r = add(f"cfg:{name}:Release", "XCBuildConfiguration", buildSettings=release, name="Release")
    return add(f"cfglist:{name}", "XCConfigurationList", buildConfigurations=[d, r],
               defaultConfigurationIsVisible=0, defaultConfigurationName="Release")


project_cfg = config_list("project", {**common, **debug_only}, {**common, **release_only})
app_cfg = config_list("app", app_settings, app_settings)
test_cfg = config_list("tests", test_settings, test_settings)

app_target = add("target:app", "PBXNativeTarget", buildConfigurationList=app_cfg,
                 buildPhases=[app_sources, app_frameworks, app_resources], buildRules=[], dependencies=[],
                 name=APP, productName=APP, productReference=app_product,
                 productType="com.apple.product-type.application")
project_id = oid("project")
proxy = add("proxy:app", "PBXContainerItemProxy", containerPortal=project_id, proxyType=1,
            remoteGlobalIDString=app_target, remoteInfo=APP)
dependency = add("dep:app", "PBXTargetDependency", target=app_target, targetProxy=proxy)
test_target = add("target:tests", "PBXNativeTarget", buildConfigurationList=test_cfg,
                  buildPhases=[test_sources, test_frameworks, test_resources], buildRules=[], dependencies=[dependency],
                  name=TESTS, productName=TESTS, productReference=test_product,
                  productType="com.apple.product-type.bundle.unit-test")

objects[project_id] = ("PBXProject", {
    "attributes": {"BuildIndependentTargetsInParallel": 1, "LastSwiftUpdateCheck": 1600, "LastUpgradeCheck": 1600,
                   "TargetAttributes": {app_target: {"CreatedOnToolsVersion": "16.0"},
                                        test_target: {"CreatedOnToolsVersion": "16.0", "TestTargetID": app_target}}},
    "buildConfigurationList": project_cfg,
    "compatibilityVersion": "Xcode 14.0",
    "developmentRegion": "en",
    "hasScannedForEncodings": 0,
    "knownRegions": ["en", "Base"],
    "mainGroup": main_group,
    "productRefGroup": products_group,
    "projectDirPath": "",
    "projectRoot": "",
    "targets": [app_target, test_target],
})

# --- Serialization ------------------------------------------------------------------


def render_value(value, indent):
    pad = "\t" * indent
    if isinstance(value, dict):
        body = "".join(f"{pad}\t{q(k)} = {render_value(v, indent + 1)};\n" for k, v in sorted(value.items()))
        return "{\n" + body + pad + "}"
    if isinstance(value, list):
        if not value:
            return "(\n" + pad + ")"
        return "(\n" + "".join(f"{pad}\t{q(v) if not isinstance(v, dict) else render_value(v, indent + 1)},\n" for v in value) + pad + ")"
    return q(value)


lines = ["// !$*UTF8*$!", "{", "\tarchiveVersion = 1;", "\tclasses = {", "\t};", "\tobjectVersion = 60;", "\tobjects = {", ""]
for isa in sorted({isa for isa, _ in objects.values()}):
    lines.append(f"/* Begin {isa} section */")
    for ident in sorted(i for i, (t, _) in objects.items() if t == isa):
        _, fields = objects[ident]
        body = {"isa": isa, **fields}
        rendered = render_value(body, 2)
        lines.append(f"\t\t{ident} = {rendered};")
    lines.append(f"/* End {isa} section */\n")
lines += ["\t};", f"\trootObject = {project_id};", "}", ""]

# Sanity check: every 24-hex reference points to a defined object.
text = "\n".join(lines)
for ref in set(re.findall(r"\b[0-9A-F]{24}\b", text)):
    if ref not in objects:
        sys.exit(f"dangling reference {ref}")

proj_dir = os.path.join(ROOT, f"{APP}.xcodeproj")
os.makedirs(os.path.join(proj_dir, "xcshareddata", "xcschemes"), exist_ok=True)
os.makedirs(os.path.join(proj_dir, "project.xcworkspace", "xcshareddata"), exist_ok=True)
with open(os.path.join(proj_dir, "project.pbxproj"), "w") as f:
    f.write(text)
with open(os.path.join(proj_dir, "project.xcworkspace", "contents.xcworkspacedata"), "w") as f:
    f.write('<?xml version="1.0" encoding="UTF-8"?>\n<Workspace\n   version = "1.0">\n   <FileRef\n      location = "self:">\n   </FileRef>\n</Workspace>\n')

def ref(target, name, product):
    return (f'<BuildableReference BuildableIdentifier = "primary" BlueprintIdentifier = "{target}" '
            f'BuildableName = "{product}" BlueprintName = "{name}" ReferencedContainer = "container:{APP}.xcodeproj"></BuildableReference>')

scheme = f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion = "1600" version = "1.7">
   <BuildAction parallelizeBuildables = "YES" buildImplicitDependencies = "YES">
      <BuildActionEntries>
         <BuildActionEntry buildForTesting = "YES" buildForRunning = "YES" buildForProfiling = "YES" buildForArchiving = "YES" buildForAnalyzing = "YES">
            {ref(app_target, APP, APP + ".app")}
         </BuildActionEntry>
      </BuildActionEntries>
   </BuildAction>
   <TestAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv = "YES">
      <Testables>
         <TestableReference skipped = "NO" parallelizable = "YES">
            {ref(test_target, TESTS, TESTS + ".xctest")}
         </TestableReference>
      </Testables>
   </TestAction>
   <LaunchAction buildConfiguration = "Debug" selectedDebuggerIdentifier = "Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier = "Xcode.DebuggerFoundation.Launcher.LLDB" launchStyle = "0" useCustomWorkingDirectory = "NO" ignoresPersistentStateOnLaunch = "NO" debugDocumentVersioning = "YES" debugServiceExtension = "internal" allowLocationSimulation = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         {ref(app_target, APP, APP + ".app")}
      </BuildableProductRunnable>
   </LaunchAction>
   <ProfileAction buildConfiguration = "Release" shouldUseLaunchSchemeArgsEnv = "YES" savedToolIdentifier = "" useCustomWorkingDirectory = "NO" debugDocumentVersioning = "YES">
      <BuildableProductRunnable runnableDebuggingMode = "0">
         {ref(app_target, APP, APP + ".app")}
      </BuildableProductRunnable>
   </ProfileAction>
   <AnalyzeAction buildConfiguration = "Debug"></AnalyzeAction>
   <ArchiveAction buildConfiguration = "Release" revealArchiveInOrganizer = "YES"></ArchiveAction>
</Scheme>
'''
with open(os.path.join(proj_dir, "xcshareddata", "xcschemes", f"{APP}.xcscheme"), "w") as f:
    f.write(scheme)

print(f"Generated {APP}.xcodeproj: {len(app_swift)} app sources, {len(test_swift)} test sources, {len(app_assets)} asset catalog(s), {len(objects)} objects")
