{
  description = "Oxibench oxi CLI (prebuilt release binaries)";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";

  outputs = { self, nixpkgs }:
    let
      # External names. Change them here.
      repo = "oxibench/oxi";
      site = "https://oxibench.foysalplanck.workers.dev";
      version = "@@VERSION@@";
      # PLACEHOLDER. This is the SHA-256 of 32 zero bytes, not a release artifact.
      placeholder = "sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";
      triples = {
        x86_64-linux = "x86_64-unknown-linux-musl";
        aarch64-linux = "aarch64-unknown-linux-musl";
        x86_64-darwin = "x86_64-apple-darwin";
        aarch64-darwin = "aarch64-apple-darwin";
      };
    in
    {
      packages = builtins.mapAttrs (system: triple:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.stdenvNoCC.mkDerivation {
            pname = "oxi";
            inherit version;
            src = pkgs.fetchurl {
              url = "https://github.com/${repo}/releases/download/v${version}/oxi-${version}-${triple}.tar.gz";
              hash = placeholder;
            };
            dontUnpack = true;
            installPhase = ''
              runHook preInstall
              mkdir -p $out/bin
              tar -xzf $src -C $out/bin oxi
              chmod 0755 $out/bin/oxi
              runHook postInstall
            '';
            meta = {
              description = "Read, transform and write every common file format";
              homepage = site;
              license = with pkgs.lib.licenses; [ mit asl20 ];
              mainProgram = "oxi";
              sourceProvenance = with pkgs.lib.sourceTypes; [ binaryNativeCode ];
              platforms = [ system ];
            };
          };
        }
      ) triples;
    };
}
