//! Public API token prices. An entry gives no authority to install or launch a model.
use crate::{
    merge::{EffectiveCandidate, EffectiveKnowledgePack},
    pack::{ModelDef, PricePerMtok},
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub type PriceTable = BTreeMap<String, BTreeMap<String, ReferencePrice>>;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Rates {
    pub input: f64,
    pub output: f64,
    pub cache_read: Option<f64>,
    pub cache_write: Option<f64>,
}

impl Rates {
    fn valid(&self) -> bool {
        [
            Some(self.input),
            Some(self.output),
            self.cache_read,
            self.cache_write,
        ]
        .into_iter()
        .flatten()
        .all(|rate| rate.is_finite() && rate >= 0.0)
    }

    pub fn cost(&self, input: u64, output: u64, cache_read: u64, cache_write: u64) -> Option<f64> {
        let cache_cost = |tokens, rate: Option<f64>| {
            if tokens == 0 {
                Some(0.0)
            } else {
                Some(tokens as f64 * rate?)
            }
        };
        let amount = (input as f64 * self.input
            + output as f64 * self.output
            + cache_cost(cache_read, self.cache_read)?
            + cache_cost(cache_write, self.cache_write)?)
            / 1_000_000.0;
        amount.is_finite().then_some(amount)
    }
}

/// `context_tiers` stays a JSON object keyed by decimal size. That is the form
/// already frozen into run config hashes. `serde_json::from_value` through an
/// internally tagged enum rejects `BTreeMap<u64, _>` (`invalid type: string
/// "272000", expected u64`), so deserialize accepts those string keys — and a
/// `{size, ...rates}` list, if one was written while the wire format was briefly
/// an array.
mod context_tiers_serde {
    use super::Rates;
    use serde::de::Error as _;
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    use std::collections::BTreeMap;

    #[derive(Deserialize, Serialize)]
    struct TierRow {
        size: u64,
        #[serde(flatten)]
        rates: Rates,
    }

    pub fn serialize<S>(tiers: &BTreeMap<u64, Rates>, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        // Same object `BTreeMap<u64, Rates>` emits: string keys, sorted by serde_json.
        tiers
            .iter()
            .map(|(size, rates)| (size.to_string(), rates))
            .collect::<BTreeMap<_, _>>()
            .serialize(serializer)
    }

    pub fn deserialize<'de, D>(deserializer: D) -> Result<BTreeMap<u64, Rates>, D::Error>
    where
        D: Deserializer<'de>,
    {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Form {
            Map(BTreeMap<String, Rates>),
            List(Vec<TierRow>),
        }

        let mut out = BTreeMap::new();
        let insert = |out: &mut BTreeMap<u64, Rates>, size, rates| {
            if out.insert(size, rates).is_some() {
                Err(D::Error::custom(format!(
                    "duplicate context tier size {size}"
                )))
            } else {
                Ok(())
            }
        };
        match Form::deserialize(deserializer)? {
            Form::Map(map) => {
                for (key, rates) in map {
                    let size: u64 = key.parse().map_err(D::Error::custom)?;
                    insert(&mut out, size, rates)?;
                }
            }
            Form::List(rows) => {
                for row in rows {
                    insert(&mut out, row.size, row.rates)?;
                }
            }
        }
        Ok(out)
    }
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct ReferencePrice {
    pub rates: Rates,
    #[serde(with = "context_tiers_serde")]
    pub context_tiers: BTreeMap<u64, Rates>,
    pub context_window: u64,
}

impl ReferencePrice {
    pub fn valid(&self) -> bool {
        self.context_window > 0
            && self.rates.valid()
            && self
                .context_tiers
                .iter()
                .all(|(size, rates)| *size > 0 && rates.valid())
    }

    pub fn rates_for_turn(&self, calls: Option<u32>, context: Option<u64>) -> Option<&Rates> {
        if self.context_tiers.is_empty() {
            return Some(&self.rates);
        }
        if calls != Some(1) {
            return None;
        }
        Some(
            self.context_tiers
                .range(..context?)
                .next_back()
                .map_or(&self.rates, |(_, rates)| rates),
        )
    }

    pub fn forecast(&self) -> PricePerMtok {
        self.context_tiers.values().fold(
            PricePerMtok {
                input: self.rates.input,
                output: self.rates.output,
            },
            |max, tier| PricePerMtok {
                input: max.input.max(tier.input),
                output: max.output.max(tier.output),
            },
        )
    }
}

pub fn apply(pack: &mut EffectiveKnowledgePack, prices: &PriceTable) {
    for (provider, models) in prices {
        let Some(prov) = pack.providers.get(provider) else {
            continue;
        };
        for (model, price) in models {
            if !price.valid() {
                continue;
            }
            let mut existing = pack
                .candidates
                .iter_mut()
                .filter(|c| c.provider == *provider && c.cli_model_arg == *model)
                .peekable();
            if existing.peek().is_some() {
                for c in
                    existing.filter(|c| c.origin_layer == "builtin" || c.origin_layer == "official")
                {
                    c.price_per_mtok = price.forecast();
                    c.reference_price = Some(price.clone());
                }
                continue;
            }
            if pack.candidates.iter().any(|c| {
                c.provider == *provider
                    && c.model_id == *model
                    && c.origin_layer != "builtin"
                    && c.origin_layer != "official"
            }) {
                continue;
            }
            // Only identities already selected in Tokage reach this layer.
            let model_id = format!("models.dev/{provider}/{model}");
            let definition = ModelDef {
                display_name: model.clone(),
                price_per_mtok: price.forecast(),
                context_window: price.context_window,
                effective_context: price.context_window,
                price_estimated: Some(true),
                skills_estimated: Some(true),
                ..Default::default()
            };
            pack.candidates.push(EffectiveCandidate {
                provider: provider.clone(),
                model_id: model_id.clone(),
                display_name: model.clone(),
                cli_model_arg: model.clone(),
                billing: prov.billing.clone(),
                roles: vec![],
                skills: Default::default(),
                price_per_mtok: definition.price_per_mtok.clone(),
                context_window: price.context_window,
                effective_context: price.context_window,
                credit_multiplier: None,
                verified: false,
                speed: None,
                tags: vec![],
                origin_layer: "models.dev".into(),
                reference_price: Some(price.clone()),
            });
            pack.models.insert(model_id.clone(), definition);
            pack.model_origins.insert(model_id, "models.dev".into());
        }
    }
}

#[cfg(test)]
mod context_tiers_wire_tests {
    use super::*;

    fn sample() -> ReferencePrice {
        let mut tiers = BTreeMap::new();
        tiers.insert(
            272_000,
            Rates {
                input: 16.0,
                output: 60.0,
                cache_read: Some(0.8),
                cache_write: Some(20.0),
            },
        );
        ReferencePrice {
            rates: Rates {
                input: 8.0,
                output: 40.0,
                cache_read: Some(0.4),
                cache_write: Some(10.0),
            },
            context_tiers: tiers,
            context_window: 1_050_000,
        }
    }

    #[test]
    fn serializes_context_tiers_as_string_keyed_object() {
        let value = serde_json::to_value(sample()).unwrap();
        let tiers = value.get("context_tiers").unwrap();
        let direct = serde_json::to_value(&sample().context_tiers).unwrap();
        assert_eq!(
            tiers, &direct,
            "config hash must stay on the object-map form"
        );
        assert!(tiers.is_object(), "{tiers}");
        assert_eq!(tiers["272000"]["input"], 16.0);
    }

    #[test]
    fn accepts_legacy_object_map_and_row_list() {
        let map = serde_json::json!({
            "rates": {"input": 1.0, "output": 2.0, "cache_read": null, "cache_write": null},
            "context_tiers": {"272000": {"input": 2.0, "output": 3.0, "cache_read": null, "cache_write": null}},
            "context_window": 1000
        });
        let list = serde_json::json!({
            "rates": {"input": 1.0, "output": 2.0, "cache_read": null, "cache_write": null},
            "context_tiers": [{"size": 272000, "input": 2.0, "output": 3.0, "cache_read": null, "cache_write": null}],
            "context_window": 1000
        });
        for value in [map, list] {
            let price: ReferencePrice = serde_json::from_value(value).unwrap();
            assert!(price.context_tiers.contains_key(&272_000));
        }
    }
}
