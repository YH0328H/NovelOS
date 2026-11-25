use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

fn walk(root: &Path, dir: &Path, pending: &mut BTreeMap<String, String>) -> Option<()> {
    for entry in fs::read_dir(dir).ok()? {
        let path = entry.ok()?.path();
        let meta = fs::symlink_metadata(&path).ok()?;
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if meta.file_attributes() & 0x400 != 0 {
                return None;
            }
        }
        if meta.is_dir() {
            walk(root, &path, pending)?;
        } else if meta.is_file() {
            let key = path.strip_prefix(root).ok()?.to_str()?.replace('\\', "/");
            let expected = pending.remove(&key)?;
            let mut file = fs::File::open(&path).ok()?;
            let mut digest = Sha256::new();
            std::io::copy(&mut file, &mut digest).ok()?;
            if format!("{:x}", digest.finalize()) != expected {
                return None;
            }
        } else {
            return None;
        }
    }
    Some(())
}

pub(super) fn verify(root: &Path, manifest: &[u8]) -> Option<()> {
    let mut pending: BTreeMap<String, String> = serde_json::from_slice(manifest).ok()?;
    if !pending.contains_key("python.exe") || root.canonicalize().ok()?.as_path() != root {
        return None;
    }
    walk(root, root, &mut pending)?;
    pending.is_empty().then_some(())
}
