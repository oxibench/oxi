//! DOCX (Office Open XML WordprocessingML) codec.

pub mod read;
pub mod write;

/// Paragraph and character styles whose formatting the `Doc` IR expresses
/// structurally (a heading level, a quote, a code block, a link). Their style
/// properties are not copied into `ParaStyle` / `TextStyle`, so the renderer
/// applies its own formatting for that structure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Semantic {
    /// An ordinary style: its properties are applied.
    None,
    /// Heading level 1 to 9.
    Heading(u8),
    /// Block quote.
    Quote,
    /// Preformatted code.
    Code,
    /// List paragraph.
    List,
    /// Footnote text.
    Note,
    /// Hyperlink or note reference character style.
    Mark,
}

fn key(id: &str, name: &str) -> (String, String) {
    let norm = |s: &str| {
        s.chars()
            .filter(|c| !c.is_whitespace() && *c != '-' && *c != '_')
            .collect::<String>()
            .to_ascii_lowercase()
    };
    (norm(id), norm(name))
}

/// Classify a paragraph style by id and display name.
pub fn semantic_para_style(id: &str, name: &str) -> Semantic {
    let (id, name) = key(id, name);
    for k in [&id, &name] {
        if let Some(n) = k.strip_prefix("heading")
            && let Ok(level) = n.parse::<u8>()
            && (1..=9).contains(&level)
        {
            return Semantic::Heading(level.min(6));
        }
        match k.as_str() {
            "quote" | "intensequote" | "blocktext" | "blockquote" | "quotations" => {
                return Semantic::Quote;
            }
            "sourcecode" | "htmlpreformatted" | "preformattedtext" | "code" | "codeblock" => {
                return Semantic::Code;
            }
            "listparagraph" | "listbullet" | "listnumber" => return Semantic::List,
            "footnotetext" | "endnotetext" | "footnote" | "endnote" => return Semantic::Note,
            _ => {}
        }
    }
    Semantic::None
}

/// Classify a character style by id and display name.
pub fn semantic_char_style(id: &str, name: &str) -> Semantic {
    let (id, name) = key(id, name);
    for k in [&id, &name] {
        match k.as_str() {
            "hyperlink" | "followedhyperlink" | "footnotereference" | "endnotereference"
            | "internetlink" => return Semantic::Mark,
            "verbatimchar" | "htmlcode" | "inlinecode" | "sourcetext" => return Semantic::Code,
            _ => {}
        }
    }
    Semantic::None
}
