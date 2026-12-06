fn main() {
    #[cfg(windows)]
    {
        println!("cargo:rerun-if-changed=../assets/fw-icon.ico");
        let mut res = winres::WindowsResource::new();
        res.set_icon("../assets/fw-icon.ico");
        res.set("ProductName", "Fireboy & Watergirl Co-op");
        res.set(
            "FileDescription",
            "Fireboy & Watergirl Crystal Temple Co-op",
        );
        res.compile().expect("failed to embed Windows icon");
    }
}
