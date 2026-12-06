fn main() {
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=../assets/ff2-icon.ico");
        let mut res = winres::WindowsResource::new();
        res.set_icon("../assets/ff2-icon.ico");
        res.set("ProductName", "Farm Frenzy 2 Co-op");
        res.set("FileDescription", "Farm Frenzy 2 Co-op");
        res.compile().expect("failed to embed Windows icon");
    }
}
