#compdef oxi

autoload -U is-at-least

_oxi() {
    typeset -A opt_args
    typeset -a _arguments_options
    local ret=1

    if is-at-least 5.2; then
        _arguments_options=(-s -S -C)
    else
        _arguments_options=(-s -C)
    fi

    local context curcontext="$curcontext" state line
    _arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'-V[Print version]' \
'--version[Print version]' \
":: :_oxi_commands" \
"*::: :->oxi" \
&& ret=0
    case $state in
    (oxi)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-command-$line[1]:"
        case $line[1] in
            (run)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
':recipe:_files' \
'*::inputs -- Input files, globs, `-` or @list.txt:_files' \
&& ret=0
;;
(probe)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::files:_files' \
&& ret=0
;;
(tools)
_arguments "${_arguments_options[@]}" : \
'--family=[]:FAMILY:(pdf image office slides sheet archive data font crypto text audio video ml render)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'--stable[Only stable tools (frozen within a major version)]' \
'--all[Include codecs and converters, not only user tools]' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
&& ret=0
;;
(help)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::topic:_default' \
&& ret=0
;;
(mcp)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
&& ret=0
;;
(completions)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
':shell:(bash zsh fish powershell elvish)' \
&& ret=0
;;
(manpages)
_arguments "${_arguments_options[@]}" : \
'--dir=[Write one page per command into DIR instead of printing oxi.1]:DIR:_files -/' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
&& ret=0
;;
(pdf)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__pdf_commands" \
"*::: :->pdf" \
&& ret=0

    case $state in
    (pdf)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-pdf-command-$line[1]:"
        case $line[1] in
            (annotate)
_arguments "${_arguments_options[@]}" : \
'--kind=[Kind of annotation \[default\: note\]]:TEXT:(note freetext highlight underline strikeout square)' \
'--page=[Page to annotate (1-based) \[range\: 1..=1000000\] \[default\: 1\]]:N:_default' \
'--rect=[Area as x,y,w,h in points from the bottom-left \[required\]]:TEXT:_default' \
'--text=[Text of the annotation]:TEXT:_default' \
'--color=[Colour\: #rrggbb, r,g,b or a name \[default\: yellow\]]:TEXT:_default' \
'--author=[Author shown by viewers]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(compress)
_arguments "${_arguments_options[@]}" : \
'--quality=[JPEG quality for re-encoded images, 1-100 \[range\: 1..=100\] \[default\: 75\] \[filter alias\: q\]]:N:_default' \
'--max-dpi=[Downsample images placed above this resolution (dots per inch) \[range\: 10..=2400\] \[default\: 150\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(crop)
_arguments "${_arguments_options[@]}" : \
'--rect=[Visible area as x,y,w,h in points from the bottom-left corner]:TEXT:_default' \
'--margin=[Margins to cut in points\: one value, or top,right,bottom,left]:TEXT:_default' \
'--pages=[Pages to crop, such as \`1-3,7\` (default all)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-attachments)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-images)
_arguments "${_arguments_options[@]}" : \
'--pages=[Pages to read, such as \`1-3,7\` (default all)]:TEXT:_default' \
'--min-size=[Skip images smaller than this many pixels on either side \[range\: 1..=100000\] \[default\: 1\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-pages)
_arguments "${_arguments_options[@]}" : \
'--pages=[Pages to keep, in order, such as \`1-3,7\` \[required\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-tables)
_arguments "${_arguments_options[@]}" : \
'--pages=[Pages to read, such as \`1-3,7\` (default all)]:TEXT:_default' \
'--header=[Treat the first row of each table as column names \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-text)
_arguments "${_arguments_options[@]}" : \
'--pages=[Pages to read, such as \`1-3,7\` (default all)]:TEXT:_default' \
'--page-separator=[Text between pages \[default\: \]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(fill-form)
_arguments "${_arguments_options[@]}" : \
'--values=[Field values\: a JSON object, or \`name=value\` pairs separated by \`;\` or new lines \[required\]]:TEXT:_default' \
'--flatten=[Flatten the form after filling it]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(flatten)
_arguments "${_arguments_options[@]}" : \
'--annotations=[Also flatten comments and other annotations, not just form fields]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(from-images)
_arguments "${_arguments_options[@]}" : \
'--page-size=[Page size\: fit (page matches each image), a4 or letter \[default\: fit\]]:TEXT:(fit a4 letter)' \
'--dpi=[Image resolution when the image does not say (dots per inch) \[range\: 1..=10000\] \[default\: 72.0\]]:NUM:_default' \
'--margin=[Margin around each image in points \[range\: 0..=1000\] \[default\: 0.0\]]:NUM:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(linearize)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(merge)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(metadata)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(ocr)
_arguments "${_arguments_options[@]}" : \
'--lang=[Language passed to the OCR engine \[default\: eng\]]:TEXT:_default' \
'--dpi=[Resolution pages are rendered at for recognition \[range\: 50..=1200\] \[default\: 300\]]:N:_default' \
'--pages=[Pages to recognise, such as \`1-3\` (default all)]:TEXT:_default' \
'--force=[Also recognise pages that already have text]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(page-numbers)
_arguments "${_arguments_options[@]}" : \
'--opt-format=[Label format; \`{n}\` is the page number and \`{total}\` the page count \[default\: {n}\]]:TEXT:_default' \
'--position=[Where on the page \[default\: bottom-center\]]:TEXT:(bottom-center bottom-right bottom-left top-center top-right top-left)' \
'--size=[Font size in points \[range\: 1..=200\] \[default\: 10.0\]]:NUM:_default' \
'--margin=[Distance from the page edge in points \[range\: 0..=500\] \[default\: 24.0\]]:NUM:_default' \
'--start=[Number of the first numbered page \[range\: -100000..=100000\] \[default\: 1\]]:N:_default' \
'--color=[Colour\: #rrggbb, r,g,b or a name \[default\: black\]]:TEXT:_default' \
'--pages=[Pages to number, such as \`2-\` (default all)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(protect)
_arguments "${_arguments_options[@]}" : \
'--user-password=[Password needed to open the file (default\: the run'\''s --password)]:TEXT:_default' \
'--owner-password=[Password that lifts the restrictions (default\: the user password)]:TEXT:_default' \
'--no-print=[Forbid printing]::BOOL:(true false yes no on off 1 0)' \
'--no-copy=[Forbid copying text and images]::BOOL:(true false yes no on off 1 0)' \
'--no-modify=[Forbid editing, annotating and filling forms]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(redact)
_arguments "${_arguments_options[@]}" : \
'--text=[Text to remove wherever it appears (exact substring)]:TEXT:_default' \
'--ignore-case=[Match the text without regard to case]::BOOL:(true false yes no on off 1 0)' \
'*--rect=[Areas to remove, each x,y,w,h in points from the bottom-left (repeatable) \[repeatable, or separate with ;\]]:TEXT:_default' \
'--pages=[Pages the areas and text apply to, such as \`1-3\` (default all)]:TEXT:_default' \
'--color=[Colour of the boxes drawn over removed content \[default\: black\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(render)
_arguments "${_arguments_options[@]}" : \
'--dpi=[Resolution in dots per inch \[range\: 1..=2400\] \[default\: 150\]]:N:_default' \
'--pages=[Pages to render, such as \`1-3,7\` (default all)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(reorder)
_arguments "${_arguments_options[@]}" : \
'--order=[New order such as \`3,1,2\`, or \`reverse\`; unlisted pages follow in their old order \[required\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(rotate)
_arguments "${_arguments_options[@]}" : \
'--angle=[Clockwise angle\: a multiple of 90 \[range\: -270..=270\] \[default\: 90\]]:N:_default' \
'--pages=[Pages to rotate, such as \`1-3,7\` (default all)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(set-metadata)
_arguments "${_arguments_options[@]}" : \
'--title=[Document title]:TEXT:_default' \
'--author=[Author]:TEXT:_default' \
'--subject=[Subject]:TEXT:_default' \
'--keywords=[Keywords]:TEXT:_default' \
'--creator=[Creating application]:TEXT:_default' \
'--producer=[Producing application]:TEXT:_default' \
'--clear=[Remove every existing field first]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(sign-visual)
_arguments "${_arguments_options[@]}" : \
'--name=[Name of the signer \[required\]]:TEXT:_default' \
'--reason=[Reason for signing]:TEXT:_default' \
'--location=[Place of signing]:TEXT:_default' \
'--date=[Date text (default\: today, from the run'\''s clock)]:TEXT:_default' \
'--page=[Page to stamp (1-based; default the last page) \[range\: 1..=1000000\]]:N:_default' \
'--rect=[Stamp area as x,y,w,h in points (default bottom right)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(split)
_arguments "${_arguments_options[@]}" : \
'*--ranges=[Page selections, one output each (such as \`1-3\` and \`4-6\`); default one file per page \[repeatable, or separate with ;\]]:TEXT:_default' \
'--every=[Split into chunks of this many pages \[range\: 1..=100000\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(strip)
_arguments "${_arguments_options[@]}" : \
'--keep-metadata=[Keep the Info dictionary and XMP metadata]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(to-pdfa)
_arguments "${_arguments_options[@]}" : \
'--strict=[Fail instead of warning when a requirement cannot be met]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(unlock)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(validate)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(watermark)
_arguments "${_arguments_options[@]}" : \
'--text=[Watermark text (ignored when an image or PDF is given as a second input) \[default\: CONFIDENTIAL\]]:TEXT:_default' \
'--size=[Font size in points \[range\: 1..=1000\] \[default\: 48.0\]]:NUM:_default' \
'--opacity=[Opacity, 0 (invisible) to 1 (opaque) \[range\: 0..=1\] \[default\: 0.3\]]:NUM:_default' \
'--angle=[Rotation in degrees, counter-clockwise \[range\: -360..=360\] \[default\: 45.0\]]:NUM:_default' \
'--color=[Colour\: #rrggbb, r,g,b or a name \[default\: gray\]]:TEXT:_default' \
'--position=[Where to place it \[default\: center\]]:TEXT:(center top bottom)' \
'--scale=[Width of an image watermark as a fraction of the page width \[range\: 0.01..=1\] \[default\: 0.5\]]:NUM:_default' \
'--behind=[Draw under the page content instead of over it]::BOOL:(true false yes no on off 1 0)' \
'--pages=[Pages to mark, such as \`1-3,7\` (default all)]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(image)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__image_commands" \
"*::: :->image" \
&& ret=0

    case $state in
    (image)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-image-command-$line[1]:"
        case $line[1] in
            (auto-orient)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(color-convert)
_arguments "${_arguments_options[@]}" : \
'--space=[Colour model\: srgb converts from the ICC profile to sRGB; gray and rgb change channels \[default\: keep\]]:TEXT:(keep srgb gray rgb)' \
'--depth=[Bits per sample \[default\: keep\]]:TEXT:(keep 8 16)' \
'--alpha=[Alpha channel\: add an opaque one, or remove it by flattening onto \`background\` \[default\: keep\]]:TEXT:(keep add remove)' \
'--background=[Background for alpha removal \[default\: white\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(compress)
_arguments "${_arguments_options[@]}" : \
'--quality=[Quality for lossy formats, 1 (smallest) to 100 (best) \[range\: 1..=100\] \[filter alias\: q\]]:N:_default' \
'--target-size=[Target file size such as 200k, 1.5M or 50000 (bytes); lossy formats search for the best quality that fits]:TEXT:_default' \
'--opt-format=[Output format; default keeps the input format]:TEXT:(png jpeg webp gif tiff bmp ico qoi avif)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(contact-sheet)
_arguments "${_arguments_options[@]}" : \
'--columns=[Images per row \[range\: 1..=100\] \[default\: 4\]]:N:_default' \
'--cell=[Thumbnail cell size in pixels \[range\: 8..=4096\] \[default\: 256\]]:N:_default' \
'--spacing=[Gap between cells and around the edge, in pixels \[range\: 0..=1000\] \[default\: 8\]]:N:_default' \
'--background=[Background colour \[default\: white\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(crop)
_arguments "${_arguments_options[@]}" : \
'--x=[Left edge in pixels \[default\: 0\]]:N:_default' \
'--y=[Top edge in pixels \[default\: 0\]]:N:_default' \
'--width=[Width in pixels \[required\] \[range\: 1..=1000000\]]:N:_default' \
'--height=[Height in pixels \[required\] \[range\: 1..=1000000\]]:N:_default' \
'--orient=[Apply the EXIF orientation first, so coordinates match the displayed image \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(edit-exif)
_arguments "${_arguments_options[@]}" : \
'*--set=[Fields to set, as Tag=Value; separate several with \`;\` (Artist=Jane;Copyright=CC-BY) \[repeatable, or separate with ;\]]:TEXT:_default' \
'*--remove=[Tags to remove by name, or \`gps\` for all location tags, or \`all\` \[repeatable, or separate with ;\]]:TEXT:_default' \
'--reencode=[Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(flip)
_arguments "${_arguments_options[@]}" : \
'--direction=[Mirror direction \[default\: horizontal\]]:TEXT:(horizontal vertical both)' \
'--orient=[Apply the EXIF orientation first \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(frames-join)
_arguments "${_arguments_options[@]}" : \
'--delay=[Delay per frame in milliseconds; default keeps each input'\''s delay (100 for stills) \[range\: 0..=65535\]]:N:_default' \
'--loop-count=[Loop count; 0 loops forever \[range\: 0..=65535\] \[default\: 0\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(frames-split)
_arguments "${_arguments_options[@]}" : \
'--opt-format=[Format of each frame file \[default\: png\]]:TEXT:(png webp gif tiff bmp qoi jpeg avif)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(icon-set)
_arguments "${_arguments_options[@]}" : \
'*--ico-sizes=[Icon sizes inside favicon.ico \[range\: 1..=256\] \[default\: 16;32;48\] \[repeatable, or separate with ;\]]:N:_default' \
'--background=[Background for apple-touch-icon.png, which iOS shows without transparency \[default\: white\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(montage)
_arguments "${_arguments_options[@]}" : \
'--columns=[Images per row; default puts all in one row \[range\: 1..=1000\]]:N:_default' \
'--spacing=[Gap between images in pixels \[range\: 0..=1000\] \[default\: 0\]]:N:_default' \
'--background=[Background colour \[default\: transparent\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(resize)
_arguments "${_arguments_options[@]}" : \
'--width=[Target width in pixels \[range\: 1..=65535\]]:N:_default' \
'--height=[Target height in pixels \[range\: 1..=65535\]]:N:_default' \
'--scale=[Scale factor instead of a size, such as 0.5 \[range\: 0.001..=100\]]:NUM:_default' \
'--fit=[contain\: fit inside the box; cover\: fill the box and crop; stretch\: exact size \[default\: contain\]]:TEXT:(contain cover stretch)' \
'--opt-filter=[Resampling filter \[default\: lanczos3\]]:TEXT:(nearest bilinear bicubic mitchell lanczos3)' \
'--no-upscale=[Never enlarge the image]::BOOL:(true false yes no on off 1 0)' \
'--orient=[Apply the EXIF orientation before resizing \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(rotate)
_arguments "${_arguments_options[@]}" : \
'--angle=[Angle in degrees, clockwise; multiples of 90 are exact \[required\] \[range\: -360..=360\]]:NUM:_default' \
'--background=[Fill for uncovered corners\: a name or #rrggbb\[aa\] \[default\: transparent\]]:TEXT:_default' \
'--expand=[Grow the canvas to fit the rotated image (otherwise keep the size) \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--orient=[Apply the EXIF orientation first \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(strip)
_arguments "${_arguments_options[@]}" : \
'--keep-icc=[Keep the ICC colour profile]::BOOL:(true false yes no on off 1 0)' \
'--keep-orientation=[Keep a minimal EXIF orientation tag (or, when re-encoding, rotate the pixels) so the image still displays upright \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--reencode=[Decode and re-encode even when PNG, JPEG or WebP could be edited losslessly]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(office)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__office_commands" \
"*::: :->office" \
&& ret=0

    case $state in
    (office)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-office-command-$line[1]:"
        case $line[1] in
            (compare)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(compare-markup)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-images)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-text)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(find-replace)
_arguments "${_arguments_options[@]}" : \
'--find=[Text (or pattern, with --regex) to find \[required\]]:TEXT:_default' \
'--replace=[Replacement text; with --regex, \$1 or \${name} insert capture groups \[default\: \]]:TEXT:_default' \
'--regex=[Treat \`find\` as a regular expression]::BOOL:(true false yes no on off 1 0)' \
'--ignore-case=[Match regardless of letter case]::BOOL:(true false yes no on off 1 0)' \
'--whole-word=[Match whole words only]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(merge)
_arguments "${_arguments_options[@]}" : \
'--separator=[What goes between documents \[default\: page-break\]]:TEXT:(page-break rule none)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(stats)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(template-fill)
_arguments "${_arguments_options[@]}" : \
'--data=[JSON data for the placeholders (or give it as a second input)]:TEXT:_default' \
'--missing=[What to do with placeholders that have no value \[default\: keep\]]:TEXT:(keep empty error)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(slides)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__slides_commands" \
"*::: :->slides" \
&& ret=0

    case $state in
    (slides)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-slides-command-$line[1]:"
        case $line[1] in
            (extract-images)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-notes)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract-text)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(merge)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(outline)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(stats)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(sheet)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__sheet_commands" \
"*::: :->sheet" \
&& ret=0

    case $state in
    (sheet)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-sheet-command-$line[1]:"
        case $line[1] in
            (clean)
_arguments "${_arguments_options[@]}" : \
'--trim=[Trim leading and trailing whitespace in cells and column names \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--empty-to-null=[Turn empty text cells into empty (null) cells \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--fix-encoding=[Repair UTF-8 text that was mis-decoded as Latin-1 (mojibake) and drop NUL and BOM characters \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--line-endings=[Turn CR LF and lone CR line endings inside cells into LF \[default\: true\]]::BOOL:(true false yes no on off 1 0)' \
'--retype=[Re-infer column types of text columns after cleaning]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(dedupe)
_arguments "${_arguments_options[@]}" : \
'*--columns=[Columns that define a duplicate; empty means all columns \[repeatable, or separate with ;\]]:TEXT:_default' \
'--keep=[Which of the duplicate rows to keep \[default\: first\]]:TEXT:(first last)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(filter)
_arguments "${_arguments_options[@]}" : \
'--expr=[Condition rows must meet, such as \`age >= 18 and city = '\''Oslo'\''\` \[required\] \[filter alias\: where\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(head)
_arguments "${_arguments_options[@]}" : \
'--rows=[Number of rows to keep from the top of each sheet \[default\: 10\] \[filter alias\: n\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(merge)
_arguments "${_arguments_options[@]}" : \
'--mode=[append\: stack rows, matching columns by name; sheets\: keep each input sheet separate \[default\: append\]]:TEXT:(append sheets)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(schema)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(select)
_arguments "${_arguments_options[@]}" : \
'*--columns=[Columns to keep, in order; rename with \`old\:new\` or \`old as new\` \[required\] \[repeatable, or separate with ;\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(sort)
_arguments "${_arguments_options[@]}" : \
'*--by=[Sort keys in order\: \`col\`, \`col\:desc\` or \`-col\` \[required\] \[repeatable, or separate with ;\]]:TEXT:_default' \
'--nulls=[Where empty cells go \[default\: last\]]:TEXT:(first last)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(split)
_arguments "${_arguments_options[@]}" : \
'--opt-format=[Format of each output file \[default\: xlsx\]]:TEXT:(xlsx ods csv tsv parquet)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(stats)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(archive)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__archive_commands" \
"*::: :->archive" \
&& ret=0

    case $state in
    (archive)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-archive-command-$line[1]:"
        case $line[1] in
            (create)
_arguments "${_arguments_options[@]}" : \
'--opt-format=[Archive format to write \[default\: zip\]]:TEXT:(zip tar tgz tbz2 txz tzst 7z gz bz2 xz zstd)' \
'--level=[Compression level, 0 (store) to 9 (smallest); the format'\''s default when unset \[range\: 0..=9\]]:N:_default' \
'--encrypt=[Encrypt with AES-256 using the run'\''s password (ZIP only)]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(extract)
_arguments "${_arguments_options[@]}" : \
'*--include=[Only extract entries matching one of these globs (\`*\`, \`?\`, \`**\`) \[repeatable, or separate with ;\]]:TEXT:_default' \
'*--exclude=[Skip entries matching one of these globs \[repeatable, or separate with ;\]]:TEXT:_default' \
'--strip-components=[Remove this many leading path components from each entry \[range\: 0..=255\] \[default\: 0\]]:N:_default' \
'--skip-unsafe=[Skip unsafe entries (path traversal, overlong names, hard links, devices) instead of failing]::BOOL:(true false yes no on off 1 0)' \
'--symlinks=[What to do with symbolic links; they are never followed or created \[default\: skip\]]:TEXT:(skip error)' \
'--nested=[Also extract archives found inside the archive, under the same limits]::BOOL:(true false yes no on off 1 0)' \
'--on-collision=[Names that differ only by letter case\: rename the later one, or fail \[default\: rename\]]:TEXT:(rename error)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(list)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(protect)
_arguments "${_arguments_options[@]}" : \
'--level=[Compression level, 0 (store) to 9 (smallest) \[range\: 0..=9\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(test)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(unlock)
_arguments "${_arguments_options[@]}" : \
'--level=[Compression level, 0 (store) to 9 (smallest) \[range\: 0..=9\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(data)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__data_commands" \
"*::: :->data" \
&& ret=0

    case $state in
    (data)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-data-command-$line[1]:"
        case $line[1] in
            (diff)
_arguments "${_arguments_options[@]}" : \
'--opt-output=[report\: a structural change list; patch\: an RFC 6902 JSON Patch that turns the first input into the second \[default\: report\]]:TEXT:(report patch)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(format)
_arguments "${_arguments_options[@]}" : \
'--indent=[Spaces per indentation level (JSON and XML; YAML always uses 2) \[range\: 1..=16\] \[default\: 2\]]:N:_default' \
'--sort-keys=[Sort object keys]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(merge)
_arguments "${_arguments_options[@]}" : \
'--arrays=[How arrays combine\: replace (later wins), concat (append), merge (deep-merge by index), union (append items not already present) \[default\: replace\]]:TEXT:(replace concat merge union)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(minify)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(query)
_arguments "${_arguments_options[@]}" : \
'--path=[JSONPath expression (RFC 9535), such as \$.store.book\[?@.price < 10\].title \[required\]]:TEXT:_default' \
'--with-paths=[Return {path, value} objects with each match'\''s normalized path]::BOOL:(true false yes no on off 1 0)' \
'--first=[Return the first match itself instead of an array (null when nothing matches)]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(sort-keys)
_arguments "${_arguments_options[@]}" : \
'--shallow=[Sort only the top-level object instead of every object]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(validate)
_arguments "${_arguments_options[@]}" : \
'--schema=[The JSON Schema itself, as JSON or YAML text; without it the last input is the schema]:TEXT:_default' \
'--strict=[Fail the run (exit code 4) when any document is invalid]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(font)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__font_commands" \
"*::: :->font" \
&& ret=0

    case $state in
    (font)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-font-command-$line[1]:"
        case $line[1] in
            (coverage)
_arguments "${_arguments_options[@]}" : \
'--text=[Text whose characters must be in the font \[required\]]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(inspect)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(rename)
_arguments "${_arguments_options[@]}" : \
'--family=[New family name \[required\]]:TEXT:_default' \
'--subfamily=[New subfamily (style) name; defaults to the current one]:TEXT:_default' \
'--full-name=[New full name; defaults to family and subfamily]:TEXT:_default' \
'--postscript-name=[New PostScript name; defaults to family-subfamily without spaces]:TEXT:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(split)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(subset)
_arguments "${_arguments_options[@]}" : \
'--text=[Keep the glyphs needed to show this text]:TEXT:_default' \
'*-u+[Unicode ranges to keep, such as \`U+0020-007E;U+00A0-00FF\` \[repeatable, or separate with ;\] \[filter alias\: u\]]:TEXT:_default' \
'*--unicodes=[Unicode ranges to keep, such as \`U+0020-007E;U+00A0-00FF\` \[repeatable, or separate with ;\] \[filter alias\: u\]]:TEXT:_default' \
'--preset=[Named character set to keep]:TEXT:(latin latin-ext)' \
'--ignore-fstype=[Subset even when the font'\''s embedding bits forbid subsetting]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(validate)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(crypto)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__crypto_commands" \
"*::: :->crypto" \
&& ret=0

    case $state in
    (crypto)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-crypto-command-$line[1]:"
        case $line[1] in
            (decrypt)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(encrypt)
_arguments "${_arguments_options[@]}" : \
'*-r+[age X25519 public keys (\`age1...\`); without them the file is encrypted to --password \[repeatable, or separate with ;\] \[filter alias\: r\]]:TEXT:_default' \
'*--recipients=[age X25519 public keys (\`age1...\`); without them the file is encrypted to --password \[repeatable, or separate with ;\] \[filter alias\: r\]]:TEXT:_default' \
'-a+[Write ASCII-armored (PEM-style) output instead of binary \[filter alias\: a\]]::BOOL:(true false yes no on off 1 0)' \
'--armor=[Write ASCII-armored (PEM-style) output instead of binary \[filter alias\: a\]]::BOOL:(true false yes no on off 1 0)' \
'--work-factor=[scrypt work factor as log2(N) for passphrase mode; 18 takes about a second \[range\: 10..=22\] \[default\: 18\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(hash)
_arguments "${_arguments_options[@]}" : \
'*-a+[Algorithms to compute; sha1 and md5 are for checksum compatibility only and are not secure \[default\: blake3\] \[repeatable, or separate with ;\] \[filter alias\: a\]]:TEXT:(blake3 sha256 sha384 sha512 sha1 md5 all)' \
'*--algorithm=[Algorithms to compute; sha1 and md5 are for checksum compatibility only and are not secure \[default\: blake3\] \[repeatable, or separate with ;\] \[filter alias\: a\]]:TEXT:(blake3 sha256 sha384 sha512 sha1 md5 all)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(keygen)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(strip)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(verify)
_arguments "${_arguments_options[@]}" : \
'--expected=[Expected digest as hex, optionally prefixed by the algorithm (\`sha256\:<hex>\`)]:TEXT:_default' \
'--algorithm=[Algorithm, when the digest length alone is ambiguous (BLAKE3 and SHA-256 are both 64 digits)]:TEXT:(blake3 sha256 sha384 sha512 sha1 md5)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(text)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__text_commands" \
"*::: :->text" \
&& ret=0

    case $state in
    (text)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-text-command-$line[1]:"
        case $line[1] in
            (count)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(diff)
_arguments "${_arguments_options[@]}" : \
'--context=[Unchanged lines of context around each change \[range\: 0..=1000\] \[default\: 3\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(diff-report)
_arguments "${_arguments_options[@]}" : \
'--context=[Unchanged lines of context around each change \[range\: 0..=1000\] \[default\: 3\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, all processed together (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(encoding-convert)
_arguments "${_arguments_options[@]}" : \
'--from=[Source encoding (WHATWG label), or auto to detect it \[default\: auto\]]:TEXT:_default' \
'--to=[Target encoding (WHATWG label) \[default\: utf-8\]]:TEXT:_default' \
'--on-error=[Characters the target cannot hold, or malformed input\: fail, or replace them (? and U+FFFD) \[default\: fail\]]:TEXT:(fail replace)' \
'--bom=[Write a byte-order mark (UTF-8 and UTF-16 only)]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(encoding-detect)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(line-endings)
_arguments "${_arguments_options[@]}" : \
'--to=[Line ending to write \[default\: lf\]]:TEXT:(lf crlf cr)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
(normalize)
_arguments "${_arguments_options[@]}" : \
'--form=[Unicode normalization form \[default\: nfc\]]:TEXT:(none nfc nfd nfkc nfkd)' \
'--trim-trailing=[Remove spaces and tabs at the end of every line]::BOOL:(true false yes no on off 1 0)' \
'--final-newline=[End the file with exactly one line break (none for an empty file)]::BOOL:(true false yes no on off 1 0)' \
'--tabs-to-spaces=[Replace tabs with spaces, using tab stops this many columns apart \[range\: 1..=16\]]:N:_default' \
'--spaces-to-tabs=[Replace leading runs of this many spaces with tabs \[range\: 1..=16\]]:N:_default' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
(render)
_arguments "${_arguments_options[@]}" : \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
":: :_oxi__subcmd__render_commands" \
"*::: :->render" \
&& ret=0

    case $state in
    (render)
        words=($line[1] "${words[@]}")
        (( CURRENT += 1 ))
        curcontext="${curcontext%:*:*}:oxi-render-command-$line[1]:"
        case $line[1] in
            (rasterize)
_arguments "${_arguments_options[@]}" : \
'--dpi=[Resolution in dots per inch (points are 1/72 inch) \[range\: 1..=2400\] \[default\: 96.0\]]:NUM:_default' \
'*--pages=[Pages to render, 1-based; all pages when empty \[repeatable, or separate with ;\]]:N:_default' \
'--transparent=[Leave the background transparent instead of white]::BOOL:(true false yes no on off 1 0)' \
'-o+[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--output=[Output path, directory (\`dir/\`), template (\`out/{stem}-p{page\:03}.png\`) or \`-\` for stdout]:PATH:_files' \
'--via=[Force the conversion through this format]:FORMAT:_default' \
'--format=[Output format, when the output has no extension]:FORMAT:_default' \
'-j+[Worker threads \[default\: CPU count\]]:N:_default' \
'--jobs=[Worker threads \[default\: CPU count\]]:N:_default' \
'--mem-limit=[Peak memory budget for inputs in flight, such as 2G \[default\: 2G\]]:SIZE:_default' \
'--timeout=[Abort a single file after this time, such as 60s \[default\: none\]]:DURATION:_default' \
'*--font-dir=[Extra font directory (repeatable)]:DIR:_files -/' \
'*--opt=[Option for implicit conversion steps, such as quality=80 (repeatable)]:KEY=VALUE:_default' \
'--limit-input=[Largest input file \[default\: 2G\]]:SIZE:_default' \
'--limit-pixels=[Most decoded pixels per image \[default\: 268000000\]]:N:_default' \
'--limit-pages=[Most pages, sheets or slides \[default\: 10000\]]:N:_default' \
'--limit-ratio=[Largest decompression ratio \[default\: 100\]]:N:_default' \
'--limit-decompressed=[Most decompressed bytes in total \[default\: 4G\]]:SIZE:_default' \
'--limit-depth=[Deepest XML or object nesting \[default\: 64\]]:N:_default' \
'--limit-entries=[Most archive entries \[default\: 100000\]]:N:_default' \
'--limit-time=[Wall time per file, same as --timeout \[default\: none\]]:DURATION:_default' \
'-y[Overwrite existing outputs]' \
'--yes[Overwrite existing outputs]' \
'--overwrite[Overwrite existing outputs]' \
'-n[Plan and validate, write nothing]' \
'--dry-run[Plan and validate, write nothing]' \
'--explain[Print the planner'\''s route and cost]' \
'--json[NDJSON events on stdout, human text off]' \
'--password[Prompt for a password (or read OXI_PASSWORD)]' \
'--strip-metadata[Remove EXIF, author and document metadata]' \
'--deterministic[Byte-identical output for identical input]' \
'--in-place[Allow outputs to replace their inputs]' \
'-X[Enable experimental tools]' \
'--experimental[Enable experimental tools]' \
'-q[Print only errors]' \
'--quiet[Print only errors]' \
'*-v[More output (-vv for progress)]' \
'*--verbose[More output (-vv for progress)]' \
'-h[Print help]' \
'--help[Print help]' \
'*::inputs -- Input files, each processed on its own (globs, `-`, @list.txt):_files' \
&& ret=0
;;
        esac
    ;;
esac
;;
        esac
    ;;
esac
}

(( $+functions[_oxi_commands] )) ||
_oxi_commands() {
    local commands; commands=(
'run:Run a saved pipeline (YAML or JSON recipe) over inputs' \
'probe:Say what a file is and what is inside it' \
'tools:List tools and their options' \
'help:Show options, examples and limits of a tool' \
'mcp:Start the MCP server (built separately)' \
'completions:Generate shell completions' \
'manpages:Generate man pages' \
'pdf:pdf tools' \
'image:image tools' \
'office:office tools' \
'slides:slides tools' \
'sheet:sheet tools' \
'archive:archive tools' \
'data:data tools' \
'font:font tools' \
'crypto:crypto tools' \
'text:text tools' \
'render:render tools' \
    )
    _describe -t commands 'oxi commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive_commands] )) ||
_oxi__subcmd__archive_commands() {
    local commands; commands=(
'create:Pack files into an archive (zip, tar, tar.gz, 7z, ...)' \
'extract:Unpack an archive to its files, refusing unsafe paths' \
'list:List the entries of an archive with sizes, modes, times and encryption' \
'protect:Encrypt every entry of a ZIP with AES-256 using the password' \
'test:Verify the integrity (CRCs, checksums) of every entry; fails on the first bad one' \
'unlock:Remove the encryption of a ZIP using the password' \
    )
    _describe -t commands 'oxi archive commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__create_commands] )) ||
_oxi__subcmd__archive__subcmd__create_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive create commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__extract_commands] )) ||
_oxi__subcmd__archive__subcmd__extract_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive extract commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__list_commands] )) ||
_oxi__subcmd__archive__subcmd__list_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive list commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__protect_commands] )) ||
_oxi__subcmd__archive__subcmd__protect_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive protect commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__test_commands] )) ||
_oxi__subcmd__archive__subcmd__test_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive test commands' commands "$@"
}
(( $+functions[_oxi__subcmd__archive__subcmd__unlock_commands] )) ||
_oxi__subcmd__archive__subcmd__unlock_commands() {
    local commands; commands=()
    _describe -t commands 'oxi archive unlock commands' commands "$@"
}
(( $+functions[_oxi__subcmd__completions_commands] )) ||
_oxi__subcmd__completions_commands() {
    local commands; commands=()
    _describe -t commands 'oxi completions commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto_commands] )) ||
_oxi__subcmd__crypto_commands() {
    local commands; commands=(
'decrypt:Decrypt an age file with --password, or with identity files given as further inputs' \
'encrypt:Encrypt any file with age, to a passphrase (scrypt) or to X25519 public keys' \
'hash:Hash a file with BLAKE3, SHA-256, SHA-384, SHA-512 (or SHA-1 / MD5, not secure)' \
'keygen:Generate an age X25519 identity file (the input is ignored)' \
'strip:Remove metadata from any file using its family'\''s own strip tool' \
'verify:Check a file against an expected digest or a sha256sum/BSD checksum file (second input)' \
    )
    _describe -t commands 'oxi crypto commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__decrypt_commands] )) ||
_oxi__subcmd__crypto__subcmd__decrypt_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto decrypt commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__encrypt_commands] )) ||
_oxi__subcmd__crypto__subcmd__encrypt_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto encrypt commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__hash_commands] )) ||
_oxi__subcmd__crypto__subcmd__hash_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto hash commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__keygen_commands] )) ||
_oxi__subcmd__crypto__subcmd__keygen_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto keygen commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__strip_commands] )) ||
_oxi__subcmd__crypto__subcmd__strip_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto strip commands' commands "$@"
}
(( $+functions[_oxi__subcmd__crypto__subcmd__verify_commands] )) ||
_oxi__subcmd__crypto__subcmd__verify_commands() {
    local commands; commands=()
    _describe -t commands 'oxi crypto verify commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data_commands] )) ||
_oxi__subcmd__data_commands() {
    local commands; commands=(
'diff:Compare two documents structurally; report changes or produce a JSON Patch' \
'format:Pretty-print a JSON, NDJSON, YAML, TOML or XML file in its own format' \
'merge:Deep-merge documents left to right\: objects merge by key, later scalars win' \
'minify:Remove insignificant whitespace (YAML becomes one-line flow style)' \
'query:Select values with a JSONPath expression (RFC 9535); returns an array of matches' \
'sort-keys:Sort object keys alphabetically (by Unicode code point), recursively by default' \
'validate:Validate documents against a JSON Schema (draft 2020-12 by default), listing every violation' \
    )
    _describe -t commands 'oxi data commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__diff_commands] )) ||
_oxi__subcmd__data__subcmd__diff_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data diff commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__format_commands] )) ||
_oxi__subcmd__data__subcmd__format_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data format commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__merge_commands] )) ||
_oxi__subcmd__data__subcmd__merge_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data merge commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__minify_commands] )) ||
_oxi__subcmd__data__subcmd__minify_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data minify commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__query_commands] )) ||
_oxi__subcmd__data__subcmd__query_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data query commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__sort-keys_commands] )) ||
_oxi__subcmd__data__subcmd__sort-keys_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data sort-keys commands' commands "$@"
}
(( $+functions[_oxi__subcmd__data__subcmd__validate_commands] )) ||
_oxi__subcmd__data__subcmd__validate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi data validate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font_commands] )) ||
_oxi__subcmd__font_commands() {
    local commands; commands=(
'coverage:List the characters of a text that a font has no glyph for' \
'inspect:Names, metrics, glyph count, axes, Unicode coverage, features and embedding rights of a font' \
'rename:Rename a font'\''s family, subfamily, full and PostScript names in every name record' \
'split:Split a TrueType/OpenType collection (.ttc/.otc) into one font file per face' \
'subset:Keep only the glyphs for some text, Unicode ranges or a preset; layout features are kept' \
'validate:Check a font'\''s table directory, checksums, required tables and offsets' \
    )
    _describe -t commands 'oxi font commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__coverage_commands] )) ||
_oxi__subcmd__font__subcmd__coverage_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font coverage commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__inspect_commands] )) ||
_oxi__subcmd__font__subcmd__inspect_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font inspect commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__rename_commands] )) ||
_oxi__subcmd__font__subcmd__rename_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font rename commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__split_commands] )) ||
_oxi__subcmd__font__subcmd__split_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font split commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__subset_commands] )) ||
_oxi__subcmd__font__subcmd__subset_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font subset commands' commands "$@"
}
(( $+functions[_oxi__subcmd__font__subcmd__validate_commands] )) ||
_oxi__subcmd__font__subcmd__validate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi font validate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__help_commands] )) ||
_oxi__subcmd__help_commands() {
    local commands; commands=()
    _describe -t commands 'oxi help commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image_commands] )) ||
_oxi__subcmd__image_commands() {
    local commands; commands=(
'auto-orient:Apply the EXIF orientation to the pixels and reset the tag to top-left' \
'color-convert:Convert to sRGB (using the ICC profile), grayscale or RGB, change bit depth or alpha' \
'compress:Re-encode an image file smaller\: toward a quality or a target size' \
'contact-sheet:Lay out thumbnails of many images in a uniform grid' \
'crop:Crop to a rectangle in displayed (EXIF-oriented) coordinates, every frame' \
'edit-exif:Set or remove individual EXIF fields; lossless for PNG, JPEG and WebP' \
'flip:Mirror horizontally, vertically or both, every frame' \
'frames-join:Assemble images into one animation (write it as GIF, WebP or APNG)' \
'frames-split:Split an animation into one file per frame (frame-001.png, ...)' \
'icon-set:Make favicon.ico plus favicon, apple-touch and Android PNG icons from one image' \
'montage:Tile many images at their own size into a grid, row or column' \
'resize:Resize to a width, height or scale (contain, cover or stretch), every frame, orientation-aware' \
'rotate:Rotate clockwise by 90, 180, 270 (exact) or any angle (bilinear), every frame' \
'strip:Remove EXIF, XMP, ICC and comments; lossless container edit for PNG, JPEG and WebP' \
    )
    _describe -t commands 'oxi image commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__auto-orient_commands] )) ||
_oxi__subcmd__image__subcmd__auto-orient_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image auto-orient commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__color-convert_commands] )) ||
_oxi__subcmd__image__subcmd__color-convert_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image color-convert commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__compress_commands] )) ||
_oxi__subcmd__image__subcmd__compress_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image compress commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__contact-sheet_commands] )) ||
_oxi__subcmd__image__subcmd__contact-sheet_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image contact-sheet commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__crop_commands] )) ||
_oxi__subcmd__image__subcmd__crop_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image crop commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__edit-exif_commands] )) ||
_oxi__subcmd__image__subcmd__edit-exif_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image edit-exif commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__flip_commands] )) ||
_oxi__subcmd__image__subcmd__flip_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image flip commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__frames-join_commands] )) ||
_oxi__subcmd__image__subcmd__frames-join_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image frames-join commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__frames-split_commands] )) ||
_oxi__subcmd__image__subcmd__frames-split_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image frames-split commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__icon-set_commands] )) ||
_oxi__subcmd__image__subcmd__icon-set_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image icon-set commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__montage_commands] )) ||
_oxi__subcmd__image__subcmd__montage_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image montage commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__resize_commands] )) ||
_oxi__subcmd__image__subcmd__resize_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image resize commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__rotate_commands] )) ||
_oxi__subcmd__image__subcmd__rotate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image rotate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__image__subcmd__strip_commands] )) ||
_oxi__subcmd__image__subcmd__strip_commands() {
    local commands; commands=()
    _describe -t commands 'oxi image strip commands' commands "$@"
}
(( $+functions[_oxi__subcmd__manpages_commands] )) ||
_oxi__subcmd__manpages_commands() {
    local commands; commands=()
    _describe -t commands 'oxi manpages commands' commands "$@"
}
(( $+functions[_oxi__subcmd__mcp_commands] )) ||
_oxi__subcmd__mcp_commands() {
    local commands; commands=()
    _describe -t commands 'oxi mcp commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office_commands] )) ||
_oxi__subcmd__office_commands() {
    local commands; commands=(
'compare:Compare two documents paragraph by paragraph and word by word' \
'compare-markup:Compare two documents and mark the changes\: deletions struck in red, insertions underlined in blue' \
'extract-images:Save every image embedded in a document, one file per image' \
'extract-text:Extract the text of a document, with footnotes listed at the end' \
'find-replace:Find and replace text across formatting runs, keeping formatting' \
'merge:Join documents into one; page setup, header and footer come from the first' \
'stats:Count words, characters and paragraphs, and report pages when the file records them' \
'template-fill:Fill {{placeholders}} and repeat table rows from JSON data' \
    )
    _describe -t commands 'oxi office commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__compare_commands] )) ||
_oxi__subcmd__office__subcmd__compare_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office compare commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__compare-markup_commands] )) ||
_oxi__subcmd__office__subcmd__compare-markup_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office compare-markup commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__extract-images_commands] )) ||
_oxi__subcmd__office__subcmd__extract-images_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office extract-images commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__extract-text_commands] )) ||
_oxi__subcmd__office__subcmd__extract-text_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office extract-text commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__find-replace_commands] )) ||
_oxi__subcmd__office__subcmd__find-replace_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office find-replace commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__merge_commands] )) ||
_oxi__subcmd__office__subcmd__merge_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office merge commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__stats_commands] )) ||
_oxi__subcmd__office__subcmd__stats_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office stats commands' commands "$@"
}
(( $+functions[_oxi__subcmd__office__subcmd__template-fill_commands] )) ||
_oxi__subcmd__office__subcmd__template-fill_commands() {
    local commands; commands=()
    _describe -t commands 'oxi office template-fill commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf_commands] )) ||
_oxi__subcmd__pdf_commands() {
    local commands; commands=(
'annotate:Add an annotation (note, free text, highlight, underline, strike-out or box)' \
'compress:Shrink a PDF\: recompress streams, downsample large images, drop unused objects' \
'crop:Crop pages to a rectangle or by margins (sets the CropBox)' \
'extract-attachments:Extract embedded files (document attachments and file attachment annotations)' \
'extract-images:Extract images\: JPEGs as stored, other images as PNG (or raw pixels without a PNG encoder)' \
'extract-pages:Keep only the selected pages, in the order given' \
'extract-tables:Extract tables (from ruling lines, or from column alignment) as one sheet per table' \
'extract-text:Extract text in reading order (columns detected, tables as tab-separated rows)' \
'fill-form:Fill AcroForm fields from a JSON object or name=value pairs' \
'flatten:Flatten form fields (and optionally annotations) into page content' \
'from-images:Make a PDF with one image per page (pixels embedded losslessly)' \
'linearize:Linearize for fast web view (first page first; hint tables are approximate)' \
'merge:Concatenate PDFs in the order given' \
'metadata:Read document metadata (title, author, dates, XMP)' \
'ocr:Recognise text on scanned pages and add it as an invisible, searchable layer (needs \`ml.ocr\`)' \
'page-numbers:Add page numbers' \
'protect:Encrypt with AES-256 (PDF 2.0 security handler, revision 6) and a password' \
'redact:Redact\: remove text and images inside areas or matching text from the content, then draw boxes' \
'render:Render pages to images' \
'reorder:Reorder pages (a list such as 3,1,2 or \`reverse\`)' \
'rotate:Rotate pages clockwise by 90, 180 or 270 degrees' \
'set-metadata:Set document metadata (Info dictionary, mirrored into XMP when present)' \
'sign-visual:Stamp a visible signature block (NOT a cryptographic signature; proves nothing about the signer)' \
'split:Split a PDF into one file per page, per range or every N pages' \
'strip:Remove metadata, XMP, JavaScript and actions, attachments, thumbnails and other hidden data' \
'to-pdfa:Convert to PDF/A-2b, best effort (embeds fonts, sRGB output intent, XMP; no veraPDF guarantee)' \
'unlock:Remove encryption using the password you supply (never cracks passwords)' \
'validate:Check a PDF'\''s structure and its PDF/A claim (structural checks only; not veraPDF)' \
'watermark:Stamp a text watermark, or the first page of a second input (an image or PDF), on pages' \
    )
    _describe -t commands 'oxi pdf commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__annotate_commands] )) ||
_oxi__subcmd__pdf__subcmd__annotate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf annotate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__compress_commands] )) ||
_oxi__subcmd__pdf__subcmd__compress_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf compress commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__crop_commands] )) ||
_oxi__subcmd__pdf__subcmd__crop_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf crop commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__extract-attachments_commands] )) ||
_oxi__subcmd__pdf__subcmd__extract-attachments_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf extract-attachments commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__extract-images_commands] )) ||
_oxi__subcmd__pdf__subcmd__extract-images_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf extract-images commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__extract-pages_commands] )) ||
_oxi__subcmd__pdf__subcmd__extract-pages_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf extract-pages commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__extract-tables_commands] )) ||
_oxi__subcmd__pdf__subcmd__extract-tables_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf extract-tables commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__extract-text_commands] )) ||
_oxi__subcmd__pdf__subcmd__extract-text_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf extract-text commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__fill-form_commands] )) ||
_oxi__subcmd__pdf__subcmd__fill-form_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf fill-form commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__flatten_commands] )) ||
_oxi__subcmd__pdf__subcmd__flatten_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf flatten commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__from-images_commands] )) ||
_oxi__subcmd__pdf__subcmd__from-images_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf from-images commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__linearize_commands] )) ||
_oxi__subcmd__pdf__subcmd__linearize_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf linearize commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__merge_commands] )) ||
_oxi__subcmd__pdf__subcmd__merge_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf merge commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__metadata_commands] )) ||
_oxi__subcmd__pdf__subcmd__metadata_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf metadata commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__ocr_commands] )) ||
_oxi__subcmd__pdf__subcmd__ocr_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf ocr commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__page-numbers_commands] )) ||
_oxi__subcmd__pdf__subcmd__page-numbers_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf page-numbers commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__protect_commands] )) ||
_oxi__subcmd__pdf__subcmd__protect_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf protect commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__redact_commands] )) ||
_oxi__subcmd__pdf__subcmd__redact_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf redact commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__render_commands] )) ||
_oxi__subcmd__pdf__subcmd__render_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf render commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__reorder_commands] )) ||
_oxi__subcmd__pdf__subcmd__reorder_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf reorder commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__rotate_commands] )) ||
_oxi__subcmd__pdf__subcmd__rotate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf rotate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__set-metadata_commands] )) ||
_oxi__subcmd__pdf__subcmd__set-metadata_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf set-metadata commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__sign-visual_commands] )) ||
_oxi__subcmd__pdf__subcmd__sign-visual_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf sign-visual commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__split_commands] )) ||
_oxi__subcmd__pdf__subcmd__split_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf split commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__strip_commands] )) ||
_oxi__subcmd__pdf__subcmd__strip_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf strip commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__to-pdfa_commands] )) ||
_oxi__subcmd__pdf__subcmd__to-pdfa_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf to-pdfa commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__unlock_commands] )) ||
_oxi__subcmd__pdf__subcmd__unlock_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf unlock commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__validate_commands] )) ||
_oxi__subcmd__pdf__subcmd__validate_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf validate commands' commands "$@"
}
(( $+functions[_oxi__subcmd__pdf__subcmd__watermark_commands] )) ||
_oxi__subcmd__pdf__subcmd__watermark_commands() {
    local commands; commands=()
    _describe -t commands 'oxi pdf watermark commands' commands "$@"
}
(( $+functions[_oxi__subcmd__probe_commands] )) ||
_oxi__subcmd__probe_commands() {
    local commands; commands=()
    _describe -t commands 'oxi probe commands' commands "$@"
}
(( $+functions[_oxi__subcmd__render_commands] )) ||
_oxi__subcmd__render_commands() {
    local commands; commands=(
'rasterize:Render pages to images, one per page' \
    )
    _describe -t commands 'oxi render commands' commands "$@"
}
(( $+functions[_oxi__subcmd__render__subcmd__rasterize_commands] )) ||
_oxi__subcmd__render__subcmd__rasterize_commands() {
    local commands; commands=()
    _describe -t commands 'oxi render rasterize commands' commands "$@"
}
(( $+functions[_oxi__subcmd__run_commands] )) ||
_oxi__subcmd__run_commands() {
    local commands; commands=()
    _describe -t commands 'oxi run commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet_commands] )) ||
_oxi__subcmd__sheet_commands() {
    local commands; commands=(
'clean:Trim whitespace, turn empty strings into nulls, fix encodings and line endings' \
'dedupe:Remove duplicate rows, comparing all or chosen columns' \
'filter:Keep rows that match a condition (comparisons, and/or/not, contains, is null)' \
'head:Keep the first N rows of each sheet' \
'merge:Combine tables\: append rows by column name, or keep inputs as separate sheets' \
'schema:Report column names, types (and inferred types of text columns) and null counts' \
'select:Choose, reorder and rename columns' \
'sort:Sort rows by one or more columns, ascending or descending (stable)' \
'split:Write each sheet to its own file, named after the sheet' \
'stats:Report row counts and per-column min, max, mean and distinct count' \
    )
    _describe -t commands 'oxi sheet commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__clean_commands] )) ||
_oxi__subcmd__sheet__subcmd__clean_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet clean commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__dedupe_commands] )) ||
_oxi__subcmd__sheet__subcmd__dedupe_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet dedupe commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__filter_commands] )) ||
_oxi__subcmd__sheet__subcmd__filter_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet filter commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__head_commands] )) ||
_oxi__subcmd__sheet__subcmd__head_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet head commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__merge_commands] )) ||
_oxi__subcmd__sheet__subcmd__merge_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet merge commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__schema_commands] )) ||
_oxi__subcmd__sheet__subcmd__schema_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet schema commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__select_commands] )) ||
_oxi__subcmd__sheet__subcmd__select_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet select commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__sort_commands] )) ||
_oxi__subcmd__sheet__subcmd__sort_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet sort commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__split_commands] )) ||
_oxi__subcmd__sheet__subcmd__split_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet split commands' commands "$@"
}
(( $+functions[_oxi__subcmd__sheet__subcmd__stats_commands] )) ||
_oxi__subcmd__sheet__subcmd__stats_commands() {
    local commands; commands=()
    _describe -t commands 'oxi sheet stats commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides_commands] )) ||
_oxi__subcmd__slides_commands() {
    local commands; commands=(
'extract-images:Extract the original image files used on the slides' \
'extract-notes:Extract the speaker notes of every slide as plain text' \
'extract-text:Extract the text of every slide as plain text, slide by slide' \
'merge:Merge PPTX decks into one, keeping each deck'\''s layouts and masters' \
'outline:Export slide titles and bullet structure as a Markdown outline' \
'stats:Report slide, word, image, table and notes counts of a deck' \
    )
    _describe -t commands 'oxi slides commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__extract-images_commands] )) ||
_oxi__subcmd__slides__subcmd__extract-images_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides extract-images commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__extract-notes_commands] )) ||
_oxi__subcmd__slides__subcmd__extract-notes_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides extract-notes commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__extract-text_commands] )) ||
_oxi__subcmd__slides__subcmd__extract-text_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides extract-text commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__merge_commands] )) ||
_oxi__subcmd__slides__subcmd__merge_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides merge commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__outline_commands] )) ||
_oxi__subcmd__slides__subcmd__outline_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides outline commands' commands "$@"
}
(( $+functions[_oxi__subcmd__slides__subcmd__stats_commands] )) ||
_oxi__subcmd__slides__subcmd__stats_commands() {
    local commands; commands=()
    _describe -t commands 'oxi slides stats commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text_commands] )) ||
_oxi__subcmd__text_commands() {
    local commands; commands=(
'count:Count bytes, characters, grapheme clusters, words and lines' \
'diff:Unified diff of two text files' \
'diff-report:Compare two text files line by line and report the changes as data' \
'encoding-convert:Re-encode text (default\: detected encoding to UTF-8); unmappable characters fail unless on_error=replace' \
'encoding-detect:Detect a text file'\''s encoding (BOM, UTF-16 pattern, UTF-8 check, then statistics)' \
'line-endings:Convert line endings to LF, CRLF or CR, warning when the input mixed them' \
'normalize:Unicode-normalize text (NFC by default), trim trailing whitespace, fix the final newline, convert tabs' \
    )
    _describe -t commands 'oxi text commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__count_commands] )) ||
_oxi__subcmd__text__subcmd__count_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text count commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__diff_commands] )) ||
_oxi__subcmd__text__subcmd__diff_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text diff commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__diff-report_commands] )) ||
_oxi__subcmd__text__subcmd__diff-report_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text diff-report commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__encoding-convert_commands] )) ||
_oxi__subcmd__text__subcmd__encoding-convert_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text encoding-convert commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__encoding-detect_commands] )) ||
_oxi__subcmd__text__subcmd__encoding-detect_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text encoding-detect commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__line-endings_commands] )) ||
_oxi__subcmd__text__subcmd__line-endings_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text line-endings commands' commands "$@"
}
(( $+functions[_oxi__subcmd__text__subcmd__normalize_commands] )) ||
_oxi__subcmd__text__subcmd__normalize_commands() {
    local commands; commands=()
    _describe -t commands 'oxi text normalize commands' commands "$@"
}
(( $+functions[_oxi__subcmd__tools_commands] )) ||
_oxi__subcmd__tools_commands() {
    local commands; commands=()
    _describe -t commands 'oxi tools commands' commands "$@"
}

if [ "$funcstack[1]" = "_oxi" ]; then
    _oxi "$@"
else
    compdef _oxi oxi
fi
