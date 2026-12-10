//! A tiny CLI for trying openapi-mod: small enough to read in one go,
//! with a couple of things worth asking the agent to change.

use std::env;

/// Italian VAT rates by category.
fn vat_rate(category: &str) -> f64 {
    match category {
        "food" | "medicine" => 0.04,
        "books" => 0.05,
        "hotel" => 0.10,
        _ => 0.22,
    }
}

/// Price including VAT, rounded to the cent.
fn gross(net: f64, category: &str) -> f64 {
    let value = net * (1.0 + vat_rate(category));
    (value * 100.0).round() / 100.0
}

fn main() {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        eprintln!("usage: rust-hello <net-price> <category>");
        std::process::exit(2);
    }
    let net: f64 = args[1].parse().expect("net price must be a number");
    println!("{:.2}", gross(net, &args[2]));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standard_rate() {
        assert_eq!(gross(100.0, "electronics"), 122.0);
    }

    #[test]
    fn reduced_rates() {
        assert_eq!(gross(100.0, "food"), 104.0);
        assert_eq!(gross(100.0, "hotel"), 110.0);
    }
}
