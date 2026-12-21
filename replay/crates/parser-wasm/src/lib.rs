//! WASM entry point for the viewer. Based on demoparser2's own wasm bindings (MIT, LaihoE),
//! reshaped so one call reads the demo once into WASM memory and runs both passes the viewer
//! needs: sampled player state per tick, and game events.
#![allow(non_snake_case)]

use parser::first_pass::parser_settings::rm_user_friendly_names;
use parser::first_pass::parser_settings::FirstPassParser;
use parser::first_pass::parser_settings::ParserInputs;
use parser::parse_demo::Parser;
use parser::parse_demo::ParsingMode::ForceSingleThreaded;
use parser::second_pass::parser_settings::create_huffman_lookup_table;
use parser::second_pass::variants::OutputSerdeHelperStruct;
use serde::Serialize;
use std::collections::HashMap;
use std::sync::Arc;
use wasm_bindgen::prelude::*;

fn strings(v: Option<Vec<JsValue>>) -> Vec<String> {
    v.unwrap_or_default().iter().filter_map(|s| s.as_string()).collect()
}

fn err<E: std::fmt::Display>(e: E) -> JsError {
    JsError::new(&format!("{}", e))
}

#[derive(Serialize)]
struct Header {
    #[serde(flatten)]
    fields: HashMap<String, String>,
}

/// Reads only the demo header (map name, build). Fast: stops after the first messages.
#[wasm_bindgen]
pub fn parseHeader(file: &[u8]) -> Result<JsValue, JsError> {
    let huf = Arc::new(create_huffman_lookup_table());
    let settings = inputs(&huf, vec![], vec![], vec![], vec![], HashMap::new(), false, true);
    let mut parser = FirstPassParser::new(&settings);
    let output = parser.parse_header_only(file).map_err(err)?;
    let mut fields = HashMap::new();
    fields.extend(output);
    let ser = serde_wasm_bindgen::Serializer::json_compatible();
    Header { fields }.serialize(&ser).map_err(err)
}

#[allow(clippy::too_many_arguments)]
fn inputs<'a>(
    huf: &'a Arc<Vec<(u8, u8)>>,
    player_props: Vec<String>,
    other_props: Vec<String>,
    events: Vec<String>,
    ticks: Vec<i32>,
    names: HashMap<String, String>,
    parse_ents: bool,
    only_header: bool,
) -> ParserInputs<'a> {
    ParserInputs {
        wanted_players: vec![],
        real_name_to_og_name: names.into_iter().collect(),
        wanted_player_props: player_props,
        wanted_other_props: other_props,
        wanted_events: events,
        parse_ents,
        wanted_ticks: ticks,
        parse_projectiles: false,
        only_header,
        list_props: false,
        only_convars: false,
        huffman_lookup_table: huf,
        order_by_steamid: false,
        wanted_prop_states: Default::default(),
        fallback_bytes: None,
        parse_grenades: false,
        parse_weapons: false,
        vector_props_as_lists: false,
    }
}

fn real_names(friendly: &[String], map: &mut HashMap<String, String>) -> Result<Vec<String>, JsError> {
    let real = rm_user_friendly_names(&friendly.to_vec()).map_err(err)?;
    for (r, f) in real.iter().zip(friendly) {
        map.insert(r.clone(), f.clone());
    }
    Ok(real)
}

/// Player props at the given ticks, as columns: { tick: [...], steamid: [...], X: [...], ... }.
#[wasm_bindgen]
pub fn parseTicks(file: &[u8], props: Option<Vec<JsValue>>, ticks: Option<Vec<i32>>) -> Result<JsValue, JsError> {
    let props = strings(props);
    let mut names = HashMap::new();
    let real = real_names(&props, &mut names)?;
    let huf = Arc::new(create_huffman_lookup_table());
    let settings = inputs(&huf, real, vec![], vec![], ticks.unwrap_or_default(), names, true, false);
    let mut parser = Parser::new(settings, ForceSingleThreaded);
    let output = parser.parse_demo(file).map_err(err)?;
    let mut prop_infos = output.prop_controller.prop_infos.clone();
    prop_infos.sort_by_key(|x| x.prop_name.clone());
    let helper = OutputSerdeHelperStruct { prop_infos, inner: output.df.into() };
    let ser = serde_wasm_bindgen::Serializer::json_compatible();
    helper.serialize(&ser).map_err(err)
}

/// Game events, each with the listed player props for every player named in it
/// (e.g. user_X, attacker_X) and the listed game-rules props.
#[wasm_bindgen]
pub fn parseEvents(
    file: &[u8],
    events: Option<Vec<JsValue>>,
    player_props: Option<Vec<JsValue>>,
    other_props: Option<Vec<JsValue>>,
) -> Result<JsValue, JsError> {
    let events = strings(events);
    let pp = strings(player_props);
    let op = strings(other_props);
    let mut names = HashMap::new();
    let real_pp = real_names(&pp, &mut names)?;
    let real_op = real_names(&op, &mut names)?;
    let huf = Arc::new(create_huffman_lookup_table());
    let settings = inputs(&huf, real_pp, real_op, events, vec![], names, true, false);
    let mut parser = Parser::new(settings, ForceSingleThreaded);
    let output = parser.parse_demo(file).map_err(err)?;
    let ser = serde_wasm_bindgen::Serializer::json_compatible();
    output.game_events.serialize(&ser).map_err(err)
}

/// Grenade projectiles in flight, one row per projectile per tick:
/// { tick, grenade_type, grenade_entity_id, x, y, z, thrower_steamid, ... } as columns.
#[wasm_bindgen]
pub fn parseGrenades(file: &[u8]) -> Result<JsValue, JsError> {
    let huf = Arc::new(create_huffman_lookup_table());
    let mut settings = inputs(&huf, vec![], vec![], vec![], vec![], HashMap::new(), true, false);
    settings.parse_projectiles = true;
    settings.parse_grenades = true;
    let mut parser = Parser::new(settings, ForceSingleThreaded);
    let output = parser.parse_demo(file).map_err(err)?;
    let mut prop_infos = output.prop_controller.prop_infos.clone();
    prop_infos.sort_by_key(|x| x.prop_name.clone());
    let helper = OutputSerdeHelperStruct { prop_infos, inner: output.df.into() };
    let ser = serde_wasm_bindgen::Serializer::json_compatible();
    helper.serialize(&ser).map_err(err)
}

/// Unpacks a .dem.bz2 (Valve's match download format) inside the worker.
#[wasm_bindgen]
pub fn decompressBz2(file: &[u8]) -> Result<Vec<u8>, JsError> {
    use std::io::Read;
    let mut out = Vec::with_capacity(file.len() * 2);
    bzip2_rs::DecoderReader::new(file).read_to_end(&mut out).map_err(err)?;
    Ok(out)
}
