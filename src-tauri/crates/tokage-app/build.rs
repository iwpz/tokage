use std::process::Command;

/// Same provenance as the desktop package, so Settings → About stays accurate
/// after `build_info` moved into the shared application crate.
fn main() {
    let commit = Command::new("git")
        .args(["rev-parse", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    let official = std::env::var("TOKAGE_OFFICIAL_BUILD").is_ok_and(|v| v == "1");
    println!("cargo:rustc-env=TOKAGE_COMMIT={commit}");
    println!(
        "cargo:rustc-env=TOKAGE_BUILD_KIND={}",
        if official { "official" } else { "local" }
    );
    println!("cargo:rerun-if-env-changed=TOKAGE_OFFICIAL_BUILD");
    println!("cargo:rerun-if-changed=../../../.git/HEAD");
    if let Ok(head) = std::fs::read_to_string("../../../.git/HEAD") {
        if let Some(r) = head.trim().strip_prefix("ref: ") {
            println!("cargo:rerun-if-changed=../../../.git/{r}");
        }
    }
}
