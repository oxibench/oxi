//! `#[derive(ToolOptions)]`: declare a tool's options once.
//!
//! See `oxi_core::options` for the attribute reference and an example.
//! The generated code refers to `::oxi_core`, so the deriving crate must
//! depend on `oxi-core`.

use proc_macro::TokenStream;
use quote::quote;
use syn::{
    Data, DeriveInput, Expr, ExprLit, Fields, Lit, RangeLimits, parse_macro_input, spanned::Spanned,
};

/// Derive `oxi_core::options::ToolOptions` for a struct with named fields.
#[proc_macro_derive(ToolOptions, attributes(opt))]
pub fn derive_tool_options(input: TokenStream) -> TokenStream {
    let input = parse_macro_input!(input as DeriveInput);
    expand(&input)
        .unwrap_or_else(|e| e.to_compile_error())
        .into()
}

fn lit_text(expr: &Expr) -> syn::Result<String> {
    match expr {
        Expr::Lit(ExprLit { lit, .. }) => Ok(match lit {
            Lit::Str(s) => s.value(),
            Lit::Int(i) => i.base10_digits().to_string(),
            Lit::Float(f) => f.base10_digits().to_string(),
            Lit::Bool(b) => b.value.to_string(),
            other => return Err(syn::Error::new(other.span(), "unsupported literal")),
        }),
        Expr::Unary(u) if matches!(u.op, syn::UnOp::Neg(_)) => {
            Ok(format!("-{}", lit_text(&u.expr)?))
        }
        other => Err(syn::Error::new(other.span(), "expected a literal")),
    }
}

fn lit_number(expr: &Expr) -> syn::Result<f64> {
    let text = lit_text(expr)?;
    text.parse::<f64>()
        .map_err(|_| syn::Error::new(expr.span(), "expected a number"))
}

fn opt_f64(v: Option<f64>) -> proc_macro2::TokenStream {
    match v {
        Some(v) => quote!(::core::option::Option::Some(#v)),
        None => quote!(::core::option::Option::None),
    }
}

fn opt_str(v: Option<&String>) -> proc_macro2::TokenStream {
    match v {
        Some(v) => quote!(::core::option::Option::Some(#v)),
        None => quote!(::core::option::Option::None),
    }
}

fn expand(input: &DeriveInput) -> syn::Result<proc_macro2::TokenStream> {
    let name = &input.ident;
    let Data::Struct(data) = &input.data else {
        return Err(syn::Error::new(
            input.span(),
            "ToolOptions can only be derived for structs",
        ));
    };
    let Fields::Named(fields) = &data.fields else {
        return Err(syn::Error::new(
            input.span(),
            "ToolOptions needs named fields",
        ));
    };

    let mut specs = Vec::new();
    let mut inits = Vec::new();

    for field in &fields.named {
        let Some(ident) = field.ident.as_ref() else {
            continue;
        };
        let ty = &field.ty;
        let opt_name = syn::ext::IdentExt::unraw(ident).to_string();

        let mut doc = String::new();
        let mut default: Option<String> = None;
        let mut alias: Option<String> = None;
        let mut min: Option<f64> = None;
        let mut max: Option<f64> = None;
        let mut choices: Vec<String> = Vec::new();
        let mut required = false;
        let mut positional = false;

        for attr in &field.attrs {
            if attr.path().is_ident("doc") {
                if let syn::Meta::NameValue(nv) = &attr.meta
                    && let Ok(text) = lit_text(&nv.value)
                {
                    if !doc.is_empty() {
                        doc.push(' ');
                    }
                    doc.push_str(text.trim());
                }
            } else if attr.path().is_ident("opt") {
                attr.parse_nested_meta(|meta| {
                    if meta.path.is_ident("required") {
                        required = true;
                    } else if meta.path.is_ident("positional") {
                        positional = true;
                    } else if meta.path.is_ident("default") {
                        default = Some(lit_text(&meta.value()?.parse::<Expr>()?)?);
                    } else if meta.path.is_ident("alias") {
                        alias = Some(lit_text(&meta.value()?.parse::<Expr>()?)?);
                    } else if meta.path.is_ident("range") {
                        let expr: Expr = meta.value()?.parse()?;
                        let Expr::Range(range) = &expr else {
                            return Err(syn::Error::new(expr.span(), "expected a range such as 1..=100"));
                        };
                        if let Some(start) = &range.start {
                            min = Some(lit_number(start)?);
                        }
                        if let Some(end) = &range.end {
                            if matches!(range.limits, RangeLimits::HalfOpen(_)) {
                                return Err(syn::Error::new(expr.span(), "use an inclusive range: a..=b"));
                            }
                            max = Some(lit_number(end)?);
                        }
                    } else if meta.path.is_ident("choices") {
                        let expr: Expr = meta.value()?.parse()?;
                        let Expr::Array(array) = &expr else {
                            return Err(syn::Error::new(expr.span(), "expected an array of strings"));
                        };
                        for elem in &array.elems {
                            choices.push(lit_text(elem)?);
                        }
                    } else {
                        return Err(meta.error("unknown opt key; expected default, range, choices, alias, required, positional"));
                    }
                    Ok(())
                })?;
            }
        }

        let default_ts = opt_str(default.as_ref());
        let alias_ts = opt_str(alias.as_ref());
        let min_ts = opt_f64(min);
        let max_ts = opt_f64(max);
        let needs_value = default.is_none();

        specs.push(quote! {
            ::oxi_core::options::OptionSpec {
                name: #opt_name,
                alias: #alias_ts,
                doc: #doc,
                ty: <#ty as ::oxi_core::options::OptField>::TYPE,
                default: #default_ts,
                required: #required
                    || (#needs_value && !<#ty as ::oxi_core::options::OptField>::OPTIONAL),
                min: #min_ts,
                max: #max_ts,
                choices: &[#(#choices),*],
                positional: #positional,
            }
        });
        inits.push(quote! {
            #ident: <#ty as ::oxi_core::options::OptField>::from_opt(opts.get(#opt_name), #opt_name)?
        });
    }

    let (impl_generics, ty_generics, where_clause) = input.generics.split_for_impl();
    Ok(quote! {
        impl #impl_generics ::oxi_core::options::ToolOptions for #name #ty_generics #where_clause {
            fn schema() -> &'static ::oxi_core::options::OptionSchema {
                static SCHEMA: ::oxi_core::options::OptionSchema =
                    ::oxi_core::options::OptionSchema { options: &[#(#specs),*] };
                &SCHEMA
            }
            fn from_options(opts: &::oxi_core::options::Options) -> ::oxi_core::Result<Self> {
                ::core::result::Result::Ok(Self { #(#inits),* })
            }
        }
    })
}
