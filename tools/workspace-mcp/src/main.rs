fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|a| a == "--workspace-tools") {
        args.next();
    }
    if let Err(error) = conductor_pro_tools::run(args) {
        eprintln!("{error}");
        std::process::exit(1);
    }
}
