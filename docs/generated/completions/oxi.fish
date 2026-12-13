# Print an optspec for argparse to handle cmd's options that are independent of any subcommand.
function __fish_oxi_global_optspecs
    string join \n o/output= y/yes n/dry-run explain via= format= json j/jobs= mem-limit= timeout= password strip-metadata deterministic in-place font-dir= X/experimental q/quiet v/verbose opt= limit-input= limit-pixels= limit-pages= limit-ratio= limit-decompressed= limit-depth= limit-entries= limit-time= h/help V/version
end

function __fish_oxi_needs_command
    # Figure out if the current invocation already has a command.
    set -l cmd (commandline -opc)
    set -e cmd[1]
    argparse -s (__fish_oxi_global_optspecs) -- $cmd 2>/dev/null
    or return
    if set -q argv[1]
        # Also print the command, so this can be used to figure out what it is.
        echo $argv[1]
        return 1
    end
    return 0
end

function __fish_oxi_using_subcommand
    set -l cmd (__fish_oxi_needs_command)
    test -z "$cmd"
    and return 1
    contains -- $cmd[1] $argv
end

complete -c oxi -n "__fish_oxi_needs_command" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_needs_command" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_needs_command" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_needs_command" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_needs_command" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_needs_command" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_needs_command" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_needs_command" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_needs_command" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_needs_command" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_needs_command" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_needs_command" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_needs_command" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_needs_command" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_needs_command" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_needs_command" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_needs_command" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_needs_command" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_needs_command" -s V -l version -d 'Print version'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "run" -d 'Run a saved pipeline (YAML or JSON recipe) over inputs'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "probe" -d 'Say what a file is and what is inside it'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "tools" -d 'List tools and their options'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "help" -d 'Show options, examples and limits of a tool'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "mcp" -d 'Start the MCP server (built separately)'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "completions" -d 'Generate shell completions'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "manpages" -d 'Generate man pages'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "pdf" -d 'pdf tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "image" -d 'image tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "office" -d 'office tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "slides" -d 'slides tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "sheet" -d 'sheet tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "archive" -d 'archive tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "data" -d 'data tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "font" -d 'font tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "crypto" -d 'crypto tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "text" -d 'text tools'
complete -c oxi -n "__fish_oxi_needs_command" -f -a "render" -d 'render tools'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand run" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand run" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand run" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand run" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand run" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand probe" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l family -r -f -a "pdf\t''
image\t''
office\t''
slides\t''
sheet\t''
archive\t''
data\t''
font\t''
crypto\t''
text\t''
audio\t''
video\t''
ml\t''
render\t''"
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l stable -d 'Only stable tools (frozen within a major version)'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l all -d 'Include codecs and converters, not only user tools'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand tools" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand help" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand help" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand help" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand help" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand help" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand mcp" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand completions" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l dir -d 'Write one page per command into DIR instead of printing oxi.1' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand manpages" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "annotate" -d 'Add an annotation (note, free text, highlight, underline, strike-out or box)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "compress" -d 'Shrink a PDF: recompress streams, downsample large images, drop unused objects'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "crop" -d 'Crop pages to a rectangle or by margins (sets the CropBox)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "extract-attachments" -d 'Extract embedded files (document attachments and file attachment annotations)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "extract-images" -d 'Extract images: JPEGs as stored, other images as PNG (or raw pixels without a PNG encoder)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "extract-pages" -d 'Keep only the selected pages, in the order given'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "extract-tables" -d 'Extract tables (from ruling lines, or from column alignment) as one sheet per table'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "extract-text" -d 'Extract text in reading order (columns detected, tables as tab-separated rows)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "fill-form" -d 'Fill AcroForm fields from a JSON object or name=value pairs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "flatten" -d 'Flatten form fields (and optionally annotations) into page content'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "from-images" -d 'Make a PDF with one image per page (pixels embedded losslessly)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "linearize" -d 'Linearize for fast web view (first page first; hint tables are approximate)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "merge" -d 'Concatenate PDFs in the order given'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "metadata" -d 'Read document metadata (title, author, dates, XMP)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "ocr" -d 'Recognise text on scanned pages and add it as an invisible, searchable layer (needs `ml.ocr`)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "page-numbers" -d 'Add page numbers'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "protect" -d 'Encrypt with AES-256 (PDF 2.0 security handler, revision 6) and a password'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "redact" -d 'Redact: remove text and images inside areas or matching text from the content, then draw boxes'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "render" -d 'Render pages to images'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "reorder" -d 'Reorder pages (a list such as 3,1,2 or `reverse`)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "rotate" -d 'Rotate pages clockwise by 90, 180 or 270 degrees'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "set-metadata" -d 'Set document metadata (Info dictionary, mirrored into XMP when present)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "sign-visual" -d 'Stamp a visible signature block (NOT a cryptographic signature; proves nothing about the signer)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "split" -d 'Split a PDF into one file per page, per range or every N pages'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "strip" -d 'Remove metadata, XMP, JavaScript and actions, attachments, thumbnails and other hidden data'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "to-pdfa" -d 'Convert to PDF/A-2b, best effort (embeds fonts, sRGB output intent, XMP; no veraPDF guarantee)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "unlock" -d 'Remove encryption using the password you supply (never cracks passwords)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "validate" -d 'Check a PDF\'s structure and its PDF/A claim (structural checks only; not veraPDF)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and not __fish_seen_subcommand_from annotate compress crop extract-attachments extract-images extract-pages extract-tables extract-text fill-form flatten from-images linearize merge metadata ocr page-numbers protect redact render reorder rotate set-metadata sign-visual split strip to-pdfa unlock validate watermark" -f -a "watermark" -d 'Stamp a text watermark, or the first page of a second input (an image or PDF), on pages'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l kind -d 'Kind of annotation [default: note]' -r -f -a "note\t''
freetext\t''
highlight\t''
underline\t''
strikeout\t''
square\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l page -d 'Page to annotate (1-based) [range: 1..=1000000] [default: 1]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l rect -d 'Area as x,y,w,h in points from the bottom-left [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l text -d 'Text of the annotation' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l color -d 'Colour: #rrggbb, r,g,b or a name [default: yellow]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l author -d 'Author shown by viewers' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from annotate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l quality -d 'JPEG quality for re-encoded images, 1-100 [range: 1..=100] [default: 75] [filter alias: q]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l max-dpi -d 'Downsample images placed above this resolution (dots per inch) [range: 10..=2400] [default: 150]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from compress" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l rect -d 'Visible area as x,y,w,h in points from the bottom-left corner' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l margin -d 'Margins to cut in points: one value, or top,right,bottom,left' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l pages -d 'Pages to crop, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from crop" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-attachments" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l pages -d 'Pages to read, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l min-size -d 'Skip images smaller than this many pixels on either side [range: 1..=100000] [default: 1]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-images" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l pages -d 'Pages to keep, in order, such as `1-3,7` [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-pages" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l pages -d 'Pages to read, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l header -d 'Treat the first row of each table as column names [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-tables" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l pages -d 'Pages to read, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l page-separator -d 'Text between pages [default: ]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from extract-text" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l values -d 'Field values: a JSON object, or `name=value` pairs separated by `;` or new lines [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l flatten -d 'Flatten the form after filling it' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from fill-form" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l annotations -d 'Also flatten comments and other annotations, not just form fields' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from flatten" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l page-size -d 'Page size: fit (page matches each image), a4 or letter [default: fit]' -r -f -a "fit\t''
a4\t''
letter\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l dpi -d 'Image resolution when the image does not say (dots per inch) [range: 1..=10000] [default: 72.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l margin -d 'Margin around each image in points [range: 0..=1000] [default: 0.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from from-images" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from linearize" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from merge" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from metadata" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l lang -d 'Language passed to the OCR engine [default: eng]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l dpi -d 'Resolution pages are rendered at for recognition [range: 50..=1200] [default: 300]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l pages -d 'Pages to recognise, such as `1-3` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l force -d 'Also recognise pages that already have text' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from ocr" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l opt-format -d 'Label format; `{n}` is the page number and `{total}` the page count [default: {n}]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l position -d 'Where on the page [default: bottom-center]' -r -f -a "bottom-center\t''
bottom-right\t''
bottom-left\t''
top-center\t''
top-right\t''
top-left\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l size -d 'Font size in points [range: 1..=200] [default: 10.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l margin -d 'Distance from the page edge in points [range: 0..=500] [default: 24.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l start -d 'Number of the first numbered page [range: -100000..=100000] [default: 1]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l color -d 'Colour: #rrggbb, r,g,b or a name [default: black]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l pages -d 'Pages to number, such as `2-` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from page-numbers" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l user-password -d 'Password needed to open the file (default: the run\'s --password)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l owner-password -d 'Password that lifts the restrictions (default: the user password)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l no-print -d 'Forbid printing' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l no-copy -d 'Forbid copying text and images' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l no-modify -d 'Forbid editing, annotating and filling forms' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from protect" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l text -d 'Text to remove wherever it appears (exact substring)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l ignore-case -d 'Match the text without regard to case' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l rect -d 'Areas to remove, each x,y,w,h in points from the bottom-left (repeatable) [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l pages -d 'Pages the areas and text apply to, such as `1-3` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l color -d 'Colour of the boxes drawn over removed content [default: black]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from redact" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l dpi -d 'Resolution in dots per inch [range: 1..=2400] [default: 150]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l pages -d 'Pages to render, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from render" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l order -d 'New order such as `3,1,2`, or `reverse`; unlisted pages follow in their old order [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from reorder" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l angle -d 'Clockwise angle: a multiple of 90 [range: -270..=270] [default: 90]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l pages -d 'Pages to rotate, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from rotate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l title -d 'Document title' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l author -d 'Author' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l subject -d 'Subject' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l keywords -d 'Keywords' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l creator -d 'Creating application' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l producer -d 'Producing application' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l clear -d 'Remove every existing field first' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from set-metadata" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l name -d 'Name of the signer [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l reason -d 'Reason for signing' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l location -d 'Place of signing' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l date -d 'Date text (default: today, from the run\'s clock)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l page -d 'Page to stamp (1-based; default the last page) [range: 1..=1000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l rect -d 'Stamp area as x,y,w,h in points (default bottom right)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from sign-visual" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l ranges -d 'Page selections, one output each (such as `1-3` and `4-6`); default one file per page [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l every -d 'Split into chunks of this many pages [range: 1..=100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from split" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l keep-metadata -d 'Keep the Info dictionary and XMP metadata' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from strip" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l strict -d 'Fail instead of warning when a requirement cannot be met' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from to-pdfa" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from unlock" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from validate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l text -d 'Watermark text (ignored when an image or PDF is given as a second input) [default: CONFIDENTIAL]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l size -d 'Font size in points [range: 1..=1000] [default: 48.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l opacity -d 'Opacity, 0 (invisible) to 1 (opaque) [range: 0..=1] [default: 0.3]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l angle -d 'Rotation in degrees, counter-clockwise [range: -360..=360] [default: 45.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l color -d 'Colour: #rrggbb, r,g,b or a name [default: gray]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l position -d 'Where to place it [default: center]' -r -f -a "center\t''
top\t''
bottom\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l scale -d 'Width of an image watermark as a fraction of the page width [range: 0.01..=1] [default: 0.5]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l behind -d 'Draw under the page content instead of over it' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l pages -d 'Pages to mark, such as `1-3,7` (default all)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand pdf; and __fish_seen_subcommand_from watermark" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "auto-orient" -d 'Apply the EXIF orientation to the pixels and reset the tag to top-left'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "color-convert" -d 'Convert to sRGB (using the ICC profile), grayscale or RGB, change bit depth or alpha'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "compress" -d 'Re-encode an image file smaller: toward a quality or a target size'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "contact-sheet" -d 'Lay out thumbnails of many images in a uniform grid'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "crop" -d 'Crop to a rectangle in displayed (EXIF-oriented) coordinates, every frame'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "edit-exif" -d 'Set or remove individual EXIF fields; lossless for PNG, JPEG and WebP'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "flip" -d 'Mirror horizontally, vertically or both, every frame'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "frames-join" -d 'Assemble images into one animation (write it as GIF, WebP or APNG)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "frames-split" -d 'Split an animation into one file per frame (frame-001.png, ...)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "icon-set" -d 'Make favicon.ico plus favicon, apple-touch and Android PNG icons from one image'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "montage" -d 'Tile many images at their own size into a grid, row or column'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "resize" -d 'Resize to a width, height or scale (contain, cover or stretch), every frame, orientation-aware'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "rotate" -d 'Rotate clockwise by 90, 180, 270 (exact) or any angle (bilinear), every frame'
complete -c oxi -n "__fish_oxi_using_subcommand image; and not __fish_seen_subcommand_from auto-orient color-convert compress contact-sheet crop edit-exif flip frames-join frames-split icon-set montage resize rotate strip" -f -a "strip" -d 'Remove EXIF, XMP, ICC and comments; lossless container edit for PNG, JPEG and WebP'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from auto-orient" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l space -d 'Colour model: srgb converts from the ICC profile to sRGB; gray and rgb change channels [default: keep]' -r -f -a "keep\t''
srgb\t''
gray\t''
rgb\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l depth -d 'Bits per sample [default: keep]' -r -f -a "keep\t''
8\t''
16\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l alpha -d 'Alpha channel: add an opaque one, or remove it by flattening onto `background` [default: keep]' -r -f -a "keep\t''
add\t''
remove\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l background -d 'Background for alpha removal [default: white]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from color-convert" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l quality -d 'Quality for lossy formats, 1 (smallest) to 100 (best) [range: 1..=100] [filter alias: q]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l target-size -d 'Target file size such as 200k, 1.5M or 50000 (bytes); lossy formats search for the best quality that fits' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l opt-format -d 'Output format; default keeps the input format' -r -f -a "png\t''
jpeg\t''
webp\t''
gif\t''
tiff\t''
bmp\t''
ico\t''
qoi\t''
avif\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from compress" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l columns -d 'Images per row [range: 1..=100] [default: 4]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l cell -d 'Thumbnail cell size in pixels [range: 8..=4096] [default: 256]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l spacing -d 'Gap between cells and around the edge, in pixels [range: 0..=1000] [default: 8]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l background -d 'Background colour [default: white]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from contact-sheet" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l x -d 'Left edge in pixels [default: 0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l y -d 'Top edge in pixels [default: 0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l width -d 'Width in pixels [required] [range: 1..=1000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l height -d 'Height in pixels [required] [range: 1..=1000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l orient -d 'Apply the EXIF orientation first, so coordinates match the displayed image [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from crop" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l set -d 'Fields to set, as Tag=Value; separate several with `;` (Artist=Jane;Copyright=CC-BY) [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l remove -d 'Tags to remove by name, or `gps` for all location tags, or `all` [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l reencode -d 'Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from edit-exif" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l direction -d 'Mirror direction [default: horizontal]' -r -f -a "horizontal\t''
vertical\t''
both\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l orient -d 'Apply the EXIF orientation first [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from flip" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l delay -d 'Delay per frame in milliseconds; default keeps each input\'s delay (100 for stills) [range: 0..=65535]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l loop-count -d 'Loop count; 0 loops forever [range: 0..=65535] [default: 0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-join" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l opt-format -d 'Format of each frame file [default: png]' -r -f -a "png\t''
webp\t''
gif\t''
tiff\t''
bmp\t''
qoi\t''
jpeg\t''
avif\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from frames-split" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l ico-sizes -d 'Icon sizes inside favicon.ico [range: 1..=256] [default: 16;32;48] [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l background -d 'Background for apple-touch-icon.png, which iOS shows without transparency [default: white]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from icon-set" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l columns -d 'Images per row; default puts all in one row [range: 1..=1000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l spacing -d 'Gap between images in pixels [range: 0..=1000] [default: 0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l background -d 'Background colour [default: transparent]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from montage" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l width -d 'Target width in pixels [range: 1..=65535]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l height -d 'Target height in pixels [range: 1..=65535]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l scale -d 'Scale factor instead of a size, such as 0.5 [range: 0.001..=100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l fit -d 'contain: fit inside the box; cover: fill the box and crop; stretch: exact size [default: contain]' -r -f -a "contain\t''
cover\t''
stretch\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l opt-filter -d 'Resampling filter [default: lanczos3]' -r -f -a "nearest\t''
bilinear\t''
bicubic\t''
mitchell\t''
lanczos3\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l no-upscale -d 'Never enlarge the image' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l orient -d 'Apply the EXIF orientation before resizing [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from resize" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l angle -d 'Angle in degrees, clockwise; multiples of 90 are exact [required] [range: -360..=360]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l background -d 'Fill for uncovered corners: a name or #rrggbb[aa] [default: transparent]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l expand -d 'Grow the canvas to fit the rotated image (otherwise keep the size) [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l orient -d 'Apply the EXIF orientation first [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from rotate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l keep-icc -d 'Keep the ICC colour profile' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l keep-orientation -d 'Keep a minimal EXIF orientation tag (or, when re-encoding, rotate the pixels) so the image still displays upright [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l reencode -d 'Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand image; and __fish_seen_subcommand_from strip" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "compare" -d 'Compare two documents paragraph by paragraph and word by word'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "compare-markup" -d 'Compare two documents and mark the changes: deletions struck in red, insertions underlined in blue'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "extract-images" -d 'Save every image embedded in a document, one file per image'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "extract-text" -d 'Extract the text of a document, with footnotes listed at the end'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "find-replace" -d 'Find and replace text across formatting runs, keeping formatting'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "merge" -d 'Join documents into one; page setup, header and footer come from the first'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "stats" -d 'Count words, characters and paragraphs, and report pages when the file records them'
complete -c oxi -n "__fish_oxi_using_subcommand office; and not __fish_seen_subcommand_from compare compare-markup extract-images extract-text find-replace merge stats template-fill" -f -a "template-fill" -d 'Fill {{placeholders}} and repeat table rows from JSON data'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from compare-markup" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-images" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from extract-text" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l find -d 'Text (or pattern, with --regex) to find [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l replace -d 'Replacement text; with --regex, $1 or ${name} insert capture groups [default: ]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l regex -d 'Treat `find` as a regular expression' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l ignore-case -d 'Match regardless of letter case' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l whole-word -d 'Match whole words only' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from find-replace" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l separator -d 'What goes between documents [default: page-break]' -r -f -a "page-break\t''
rule\t''
none\t''"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from merge" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from stats" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l data -d 'JSON data for the placeholders (or give it as a second input)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l missing -d 'What to do with placeholders that have no value [default: keep]' -r -f -a "keep\t''
empty\t''
error\t''"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand office; and __fish_seen_subcommand_from template-fill" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "extract-images" -d 'Extract the original image files used on the slides'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "extract-notes" -d 'Extract the speaker notes of every slide as plain text'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "extract-text" -d 'Extract the text of every slide as plain text, slide by slide'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "merge" -d 'Merge PPTX decks into one, keeping each deck\'s layouts and masters'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "outline" -d 'Export slide titles and bullet structure as a Markdown outline'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and not __fish_seen_subcommand_from extract-images extract-notes extract-text merge outline stats" -f -a "stats" -d 'Report slide, word, image, table and notes counts of a deck'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-images" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-notes" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from extract-text" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from merge" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from outline" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand slides; and __fish_seen_subcommand_from stats" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "clean" -d 'Trim whitespace, turn empty strings into nulls, fix encodings and line endings'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "dedupe" -d 'Remove duplicate rows, comparing all or chosen columns'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "filter" -d 'Keep rows that match a condition (comparisons, and/or/not, contains, is null)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "head" -d 'Keep the first N rows of each sheet'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "merge" -d 'Combine tables: append rows by column name, or keep inputs as separate sheets'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "schema" -d 'Report column names, types (and inferred types of text columns) and null counts'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "select" -d 'Choose, reorder and rename columns'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "sort" -d 'Sort rows by one or more columns, ascending or descending (stable)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "split" -d 'Write each sheet to its own file, named after the sheet'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and not __fish_seen_subcommand_from clean dedupe filter head merge schema select sort split stats" -f -a "stats" -d 'Report row counts and per-column min, max, mean and distinct count'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l trim -d 'Trim leading and trailing whitespace in cells and column names [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l empty-to-null -d 'Turn empty text cells into empty (null) cells [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l fix-encoding -d 'Repair UTF-8 text that was mis-decoded as Latin-1 (mojibake) and drop NUL and BOM characters [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l line-endings -d 'Turn CR LF and lone CR line endings inside cells into LF [default: true]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l retype -d 'Re-infer column types of text columns after cleaning' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from clean" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l columns -d 'Columns that define a duplicate; empty means all columns [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l keep -d 'Which of the duplicate rows to keep [default: first]' -r -f -a "first\t''
last\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from dedupe" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l expr -d 'Condition rows must meet, such as `age >= 18 and city = \'Oslo\'` [required] [filter alias: where]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from filter" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l rows -d 'Number of rows to keep from the top of each sheet [default: 10] [filter alias: n]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from head" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l mode -d 'append: stack rows, matching columns by name; sheets: keep each input sheet separate [default: append]' -r -f -a "append\t''
sheets\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from merge" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from schema" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l columns -d 'Columns to keep, in order; rename with `old:new` or `old as new` [required] [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from select" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l by -d 'Sort keys in order: `col`, `col:desc` or `-col` [required] [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l nulls -d 'Where empty cells go [default: last]' -r -f -a "first\t''
last\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from sort" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l opt-format -d 'Format of each output file [default: xlsx]' -r -f -a "xlsx\t''
ods\t''
csv\t''
tsv\t''
parquet\t''"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from split" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand sheet; and __fish_seen_subcommand_from stats" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "create" -d 'Pack files into an archive (zip, tar, tar.gz, 7z, ...)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "extract" -d 'Unpack an archive to its files, refusing unsafe paths'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "list" -d 'List the entries of an archive with sizes, modes, times and encryption'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "protect" -d 'Encrypt every entry of a ZIP with AES-256 using the password'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "test" -d 'Verify the integrity (CRCs, checksums) of every entry; fails on the first bad one'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and not __fish_seen_subcommand_from create extract list protect test unlock" -f -a "unlock" -d 'Remove the encryption of a ZIP using the password'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l opt-format -d 'Archive format to write [default: zip]' -r -f -a "zip\t''
tar\t''
tgz\t''
tbz2\t''
txz\t''
tzst\t''
7z\t''
gz\t''
bz2\t''
xz\t''
zstd\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l level -d 'Compression level, 0 (store) to 9 (smallest); the format\'s default when unset [range: 0..=9]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l encrypt -d 'Encrypt with AES-256 using the run\'s password (ZIP only)' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from create" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l include -d 'Only extract entries matching one of these globs (`*`, `?`, `**`) [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l exclude -d 'Skip entries matching one of these globs [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l strip-components -d 'Remove this many leading path components from each entry [range: 0..=255] [default: 0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l skip-unsafe -d 'Skip unsafe entries (path traversal, overlong names, hard links, devices) instead of failing' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l symlinks -d 'What to do with symbolic links; they are never followed or created [default: skip]' -r -f -a "skip\t''
error\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l nested -d 'Also extract archives found inside the archive, under the same limits' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l on-collision -d 'Names that differ only by letter case: rename the later one, or fail [default: rename]' -r -f -a "rename\t''
error\t''"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from extract" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from list" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l level -d 'Compression level, 0 (store) to 9 (smallest) [range: 0..=9]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from protect" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from test" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l level -d 'Compression level, 0 (store) to 9 (smallest) [range: 0..=9]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand archive; and __fish_seen_subcommand_from unlock" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "diff" -d 'Compare two documents structurally; report changes or produce a JSON Patch'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "format" -d 'Pretty-print a JSON, NDJSON, YAML, TOML or XML file in its own format'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "merge" -d 'Deep-merge documents left to right: objects merge by key, later scalars win'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "minify" -d 'Remove insignificant whitespace (YAML becomes one-line flow style)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "query" -d 'Select values with a JSONPath expression (RFC 9535); returns an array of matches'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "sort-keys" -d 'Sort object keys alphabetically (by Unicode code point), recursively by default'
complete -c oxi -n "__fish_oxi_using_subcommand data; and not __fish_seen_subcommand_from diff format merge minify query sort-keys validate" -f -a "validate" -d 'Validate documents against a JSON Schema (draft 2020-12 by default), listing every violation'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l opt-output -d 'report: a structural change list; patch: an RFC 6902 JSON Patch that turns the first input into the second [default: report]' -r -f -a "report\t''
patch\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from diff" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l indent -d 'Spaces per indentation level (JSON and XML; YAML always uses 2) [range: 1..=16] [default: 2]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l sort-keys -d 'Sort object keys' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from format" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l arrays -d 'How arrays combine: replace (later wins), concat (append), merge (deep-merge by index), union (append items not already present) [default: replace]' -r -f -a "replace\t''
concat\t''
merge\t''
union\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from merge" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from minify" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l path -d 'JSONPath expression (RFC 9535), such as $.store.book[?@.price < 10].title [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l with-paths -d 'Return {path, value} objects with each match\'s normalized path' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l first -d 'Return the first match itself instead of an array (null when nothing matches)' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from query" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l shallow -d 'Sort only the top-level object instead of every object' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from sort-keys" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l schema -d 'The JSON Schema itself, as JSON or YAML text; without it the last input is the schema' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l strict -d 'Fail the run (exit code 4) when any document is invalid' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand data; and __fish_seen_subcommand_from validate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "coverage" -d 'List the characters of a text that a font has no glyph for'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "inspect" -d 'Names, metrics, glyph count, axes, Unicode coverage, features and embedding rights of a font'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "rename" -d 'Rename a font\'s family, subfamily, full and PostScript names in every name record'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "split" -d 'Split a TrueType/OpenType collection (.ttc/.otc) into one font file per face'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "subset" -d 'Keep only the glyphs for some text, Unicode ranges or a preset; layout features are kept'
complete -c oxi -n "__fish_oxi_using_subcommand font; and not __fish_seen_subcommand_from coverage inspect rename split subset validate" -f -a "validate" -d 'Check a font\'s table directory, checksums, required tables and offsets'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l text -d 'Text whose characters must be in the font [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from coverage" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from inspect" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l family -d 'New family name [required]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l subfamily -d 'New subfamily (style) name; defaults to the current one' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l full-name -d 'New full name; defaults to family and subfamily' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l postscript-name -d 'New PostScript name; defaults to family-subfamily without spaces' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from rename" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from split" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l text -d 'Keep the glyphs needed to show this text' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s u -l unicodes -d 'Unicode ranges to keep, such as `U+0020-007E;U+00A0-00FF` [repeatable, or separate with ;] [filter alias: u]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l preset -d 'Named character set to keep' -r -f -a "latin\t''
latin-ext\t''"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l ignore-fstype -d 'Subset even when the font\'s embedding bits forbid subsetting' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from subset" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand font; and __fish_seen_subcommand_from validate" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "decrypt" -d 'Decrypt an age file with --password, or with identity files given as further inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "encrypt" -d 'Encrypt any file with age, to a passphrase (scrypt) or to X25519 public keys'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "hash" -d 'Hash a file with BLAKE3, SHA-256, SHA-384, SHA-512 (or SHA-1 / MD5, not secure)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "keygen" -d 'Generate an age X25519 identity file (the input is ignored)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "strip" -d 'Remove metadata from any file using its family\'s own strip tool'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and not __fish_seen_subcommand_from decrypt encrypt hash keygen strip verify" -f -a "verify" -d 'Check a file against an expected digest or a sha256sum/BSD checksum file (second input)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from decrypt" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s r -l recipients -d 'age X25519 public keys (`age1...`); without them the file is encrypted to --password [repeatable, or separate with ;] [filter alias: r]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s a -l armor -d 'Write ASCII-armored (PEM-style) output instead of binary [filter alias: a]' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l work-factor -d 'scrypt work factor as log2(N) for passphrase mode; 18 takes about a second [range: 10..=22] [default: 18]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from encrypt" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s a -l algorithm -d 'Algorithms to compute; sha1 and md5 are for checksum compatibility only and are not secure [default: blake3] [repeatable, or separate with ;] [filter alias: a]' -r -f -a "blake3\t''
sha256\t''
sha384\t''
sha512\t''
sha1\t''
md5\t''
all\t''"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from hash" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from keygen" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from strip" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l expected -d 'Expected digest as hex, optionally prefixed by the algorithm (`sha256:<hex>`)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l algorithm -d 'Algorithm, when the digest length alone is ambiguous (BLAKE3 and SHA-256 are both 64 digits)' -r -f -a "blake3\t''
sha256\t''
sha384\t''
sha512\t''
sha1\t''
md5\t''"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand crypto; and __fish_seen_subcommand_from verify" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "count" -d 'Count bytes, characters, grapheme clusters, words and lines'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "diff" -d 'Unified diff of two text files'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "diff-report" -d 'Compare two text files line by line and report the changes as data'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "encoding-convert" -d 'Re-encode text (default: detected encoding to UTF-8); unmappable characters fail unless on_error=replace'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "encoding-detect" -d 'Detect a text file\'s encoding (BOM, UTF-16 pattern, UTF-8 check, then statistics)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "line-endings" -d 'Convert line endings to LF, CRLF or CR, warning when the input mixed them'
complete -c oxi -n "__fish_oxi_using_subcommand text; and not __fish_seen_subcommand_from count diff diff-report encoding-convert encoding-detect line-endings normalize" -f -a "normalize" -d 'Unicode-normalize text (NFC by default), trim trailing whitespace, fix the final newline, convert tabs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from count" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l context -d 'Unchanged lines of context around each change [range: 0..=1000] [default: 3]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l context -d 'Unchanged lines of context around each change [range: 0..=1000] [default: 3]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from diff-report" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l from -d 'Source encoding (WHATWG label), or auto to detect it [default: auto]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l to -d 'Target encoding (WHATWG label) [default: utf-8]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l on-error -d 'Characters the target cannot hold, or malformed input: fail, or replace them (? and U+FFFD) [default: fail]' -r -f -a "fail\t''
replace\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l bom -d 'Write a byte-order mark (UTF-8 and UTF-16 only)' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-convert" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from encoding-detect" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l to -d 'Line ending to write [default: lf]' -r -f -a "lf\t''
crlf\t''
cr\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from line-endings" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l form -d 'Unicode normalization form [default: nfc]' -r -f -a "none\t''
nfc\t''
nfd\t''
nfkc\t''
nfkd\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l trim-trailing -d 'Remove spaces and tabs at the end of every line' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l final-newline -d 'End the file with exactly one line break (none for an empty file)' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l tabs-to-spaces -d 'Replace tabs with spaces, using tab stops this many columns apart [range: 1..=16]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l spaces-to-tabs -d 'Replace leading runs of this many spaces with tabs [range: 1..=16]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand text; and __fish_seen_subcommand_from normalize" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -s h -l help -d 'Print help'
complete -c oxi -n "__fish_oxi_using_subcommand render; and not __fish_seen_subcommand_from rasterize" -f -a "rasterize" -d 'Render pages to images, one per page'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l dpi -d 'Resolution in dots per inch (points are 1/72 inch) [range: 1..=2400] [default: 96.0]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l pages -d 'Pages to render, 1-based; all pages when empty [repeatable, or separate with ;]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l transparent -d 'Leave the background transparent instead of white' -r -f -a "true\t''
false\t''
yes\t''
no\t''
on\t''
off\t''
1\t''
0\t''"
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s o -l output -d 'Output path, directory (`dir/`), template (`out/{stem}-p{page:03}.png`) or `-` for stdout' -r -F
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l via -d 'Force the conversion through this format' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l format -d 'Output format, when the output has no extension' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s j -l jobs -d 'Worker threads [default: CPU count]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l mem-limit -d 'Peak memory budget for inputs in flight, such as 2G [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l timeout -d 'Abort a single file after this time, such as 60s [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l font-dir -d 'Extra font directory (repeatable)' -r -f -a "(__fish_complete_directories)"
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l opt -d 'Option for implicit conversion steps, such as quality=80 (repeatable)' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-input -d 'Largest input file [default: 2G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-pixels -d 'Most decoded pixels per image [default: 268000000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-pages -d 'Most pages, sheets or slides [default: 10000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-ratio -d 'Largest decompression ratio [default: 100]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-decompressed -d 'Most decompressed bytes in total [default: 4G]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-depth -d 'Deepest XML or object nesting [default: 64]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-entries -d 'Most archive entries [default: 100000]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l limit-time -d 'Wall time per file, same as --timeout [default: none]' -r
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s y -l yes -l overwrite -d 'Overwrite existing outputs'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s n -l dry-run -d 'Plan and validate, write nothing'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l explain -d 'Print the planner\'s route and cost'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l json -d 'NDJSON events on stdout, human text off'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l password -d 'Prompt for a password (or read OXI_PASSWORD)'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l strip-metadata -d 'Remove EXIF, author and document metadata'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l deterministic -d 'Byte-identical output for identical input'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -l in-place -d 'Allow outputs to replace their inputs'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s X -l experimental -d 'Enable experimental tools'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s q -l quiet -d 'Print only errors'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s v -l verbose -d 'More output (-vv for progress)'
complete -c oxi -n "__fish_oxi_using_subcommand render; and __fish_seen_subcommand_from rasterize" -s h -l help -d 'Print help'
