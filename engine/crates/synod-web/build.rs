use std::{env, fs, path::PathBuf};

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    if env::var_os("CARGO_FEATURE_EMBED_UI").is_none() {
        return;
    }
    println!("cargo:rerun-if-env-changed=SYNOD_WEB_DIST");
    let dist = env::var_os("SYNOD_WEB_DIST")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("../../../dist"));
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    for file in ["synod.css", "synod.js", "favicon.svg", "index.html"] {
        let path = dist.join(file);
        println!("cargo:rerun-if-changed={}", path.display());
        assert!(
            path.symlink_metadata()
                .is_ok_and(|m| m.is_file() && m.len() > 0),
            "Missing or invalid {file}. Run npm run build:web (or npx --no-install vite build --mode browser) in the repository root before embedding."
        );
        let target = out.join(file);
        if file != "index.html" {
            fs::copy(path, target).expect("copy web asset");
            continue;
        }
        let html = fs::read_to_string(path).expect("read Vite index");
        for marker in [
            "./synod.js",
            "./synod.css",
            "./favicon.svg",
            "connect-src 'none'",
            "</head>",
        ] {
            assert!(
                html.contains(marker),
                "Unexpected Vite output. Missing {marker}"
            );
        }
        // Keep the Electron document untouched. Load the transport before the deferred IIFE.
        let html = html
            .replace("connect-src 'none'", "connect-src 'self'")
            .replacen(
                "</head>",
                "<script src=\"/bootstrap.js\"></script></head>",
                1,
            );
        fs::write(target, html).expect("write web entry document");
    }
}
