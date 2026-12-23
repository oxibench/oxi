# External names. Change them here.
REPO = "oxibench/oxi".freeze
SITE = "https://oxibench.foysalplanck.workers.dev".freeze
# Tap repository: oxibench/homebrew-tap, which Homebrew calls oxibench/tap.
# Until the formula is in homebrew-core: brew install oxibench/tap/oxi
# SHA256 values are placeholders. The release workflow fills them.

class Oxi < Formula
  desc "Read, transform and write every common file format"
  homepage SITE
  version "@@VERSION@@"
  license "MIT OR Apache-2.0"

  on_macos do
    on_arm do
      url "https://github.com/#{REPO}/releases/download/v@@VERSION@@/oxi-@@VERSION@@-aarch64-apple-darwin.tar.gz"
      sha256 "PLACEHOLDER_SHA256_AARCH64_APPLE_DARWIN"
    end
    on_intel do
      url "https://github.com/#{REPO}/releases/download/v@@VERSION@@/oxi-@@VERSION@@-x86_64-apple-darwin.tar.gz"
      sha256 "PLACEHOLDER_SHA256_X86_64_APPLE_DARWIN"
    end
  end

  on_linux do
    on_arm do
      url "https://github.com/#{REPO}/releases/download/v@@VERSION@@/oxi-@@VERSION@@-aarch64-unknown-linux-musl.tar.gz"
      sha256 "PLACEHOLDER_SHA256_AARCH64_UNKNOWN_LINUX_MUSL"
    end
    on_intel do
      url "https://github.com/#{REPO}/releases/download/v@@VERSION@@/oxi-@@VERSION@@-x86_64-unknown-linux-musl.tar.gz"
      sha256 "PLACEHOLDER_SHA256_X86_64_UNKNOWN_LINUX_MUSL"
    end
  end

  def install
    bin.install "oxi"
    # `oxi completions <bash|zsh|fish|powershell|elvish>`
    generate_completions_from_executable(bin/"oxi", "completions")
    # `oxi manpages --dir DIR` writes one page per command.
    man_dir = buildpath/"man1"
    man_dir.mkpath
    system bin/"oxi", "manpages", "--dir", man_dir
    man1.install Dir[man_dir/"*.1"]
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/oxi --version")
  end
end
