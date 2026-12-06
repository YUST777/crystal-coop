fn main() {
    #[cfg(windows)]
    {
        let mut res = winres::WindowsResource::new();
        res.set_icon("../desktop/build/icon.ico");
        res.set("ProductName", "Crystal Co-op");
        res.set(
            "FileDescription",
            "Fireboy & Watergirl Crystal Temple Real Multiplayer",
        );
        if let Err(e) = res.compile() {
            println!("cargo:warning=winres failed: {e}");
        }
    }
}
