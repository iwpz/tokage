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

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct ReferencePrice {
    pub rates: Rates,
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
