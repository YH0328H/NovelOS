fn main() {
    println!("cargo:rerun-if-env-changed=NOVELOS_BACKEND_MANIFEST");
    let manifest = std::env::var_os("NOVELOS_BACKEND_MANIFEST")
        .map(|path| {
            if std::env::var("TARGET").as_deref() == Ok("x86_64-pc-windows-msvc") {
                println!("cargo:rustc-link-arg=/Brepro");
            }
            println!("cargo:rerun-if-changed={}", path.to_string_lossy());
            std::fs::read(path).expect("read bundled backend manifest")
        })
        .unwrap_or_default();
    std::fs::write(
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR"))
            .join("backend-manifest.json"),
        manifest,
    )
    .expect("embed bundled backend manifest");
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(&["desktop_identity"])),
    )
    .expect("failed to generate desktop permissions");
}
