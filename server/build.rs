// The engine this server is built with (the release number and commit Cargo.lock pins the `kairos`
// git dependency to), for /api/info: the engine card shows it, and games played here record it.
fn main() {
    let lock = concat!(env!("CARGO_MANIFEST_DIR"), "/../Cargo.lock");
    println!("cargo:rerun-if-changed={lock}");
    let text = std::fs::read_to_string(lock).unwrap_or_default();
    let package = text.split("[[package]]").find(|p| p.lines().any(|l| l.trim() == "name = \"kairos\"")).unwrap_or_default();
    let field = |key: &str| package.lines().find_map(|l| l.trim().strip_prefix(key)?.strip_prefix(" = \"")?.strip_suffix('"')).unwrap_or_default();
    let rev = field("source").rsplit_once('#').map_or("", |(_, r)| r);
    println!("cargo:rustc-env=KAIROS_ENGINE_VERSION={}", field("version"));
    println!("cargo:rustc-env=KAIROS_ENGINE_REV={rev}");
}
