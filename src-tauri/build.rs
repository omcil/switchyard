fn main() {
    // Declaring the command makes Tauri check it against the capability file, so only the
    // app's own pages in the app's own windows can call it.
    let m = tauri_build::AppManifest::new().commands(&["rpc"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(m)).expect("build failed");
}
