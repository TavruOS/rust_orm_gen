use rust_orm_gen::models::{compile, generate, Request};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, process::Command};

struct Temp(PathBuf);
impl Temp {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "orm-models-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn request(provider: &str, columns: Value, schema: Value) -> Request {
    serde_json::from_value(json!({"formatVersion":1,"provider":provider,"schema":"app","tables":[{"name":"items","columns":columns,"recordSchema":schema}]})).unwrap()
}
fn col(name: &str, ty: &str, nullable: bool) -> Value {
    json!({"name":name,"dataType":ty,"nullable":nullable})
}

#[test]
fn generated_models_compile_and_roundtrip_for_every_provider() {
    let temp = Temp::new();
    let fixtures = [
        (
            "duckdb",
            request(
                "duckdb",
                json!([
                    col("gen", "UBIGINT", false),
                    col("tags", "INTEGER[]", true),
                    col("price", "DECIMAL(20,2)", true),
                    col("date", "DATE", true)
                ]),
                Value::Null,
            ),
            json!({"gen":18446744073709551615u64,"tags":[1,null,-3],"price":"10.25","date":"2026-12-29"}),
        ),
        (
            "mariadb",
            request(
                "mariadb",
                json!([
                    col("id", "BIGINT UNSIGNED", false),
                    col("duration", "TIME", false),
                    col("active", "tinyint(1)", false)
                ]),
                Value::Null,
            ),
            json!({"id":18446744073709551615u64,"duration":"-100:00:00","active":2}),
        ),
        (
            "sqlite",
            request(
                "sqlite",
                json!([col("id", "INTEGER", false), col("note-text", "TEXT", true)]),
                Value::Null,
            ),
            json!({"id":-123,"note-text":"hello"}),
        ),
        (
            "chromadb",
            request(
                "chromadb",
                json!([]),
                json!({"kind":"chroma","dimension":3}),
            ),
            json!({"id":"abc","embedding":[1.0,0.5,0.0],"metadata":{"unknown":{"nested":true}}}),
        ),
        (
            "pinecone",
            request(
                "pinecone",
                json!([]),
                json!({"kind":"pinecone","fields":{"title":{"dataType":"string"},"dense":{"dataType":"dense_vector","dimension":3},"sparse":{"dataType":"sparse_vector"}}}),
            ),
            json!({"_id":"abc","title":"hello","dense":[1.0,0.5,0.0],"sparse":{"indices":[2],"values":[0.5]},"unknown":{"nested":true}}),
        ),
        (
            "qdrant",
            request(
                "qdrant",
                json!([]),
                json!({"kind":"qdrant","single":false,"vectors":{"dense":{"dimension":3,"multi":false},"tokens":{"dimension":3,"multi":true}},"sparse":["keywords"]}),
            ),
            json!({"id":"550e8400-e29b-41d4-a716-446655440000","vector":{"dense":[1.0,0.5,0.0],"tokens":[[1.0,0.5,0.0]],"keywords":{"indices":[3],"values":[0.5]},"future":[1,2]},"payload":{"indexed_but_dynamic":{"nested":true}}}),
        ),
        (
            "weaviate",
            request(
                "weaviate",
                json!([]),
                json!({"kind":"weaviate","fields":[{"name":"title","dataTypes":["text"]},{"name":"tags","dataTypes":["text[]"]},{"name":"related","dataTypes":["Article"]},{"name":"published","dataTypes":["date"]}]}),
            ),
            json!({"title":"hello","tags":["a",null],"related":[{"beacon":"weaviate://localhost/Article/123","custom":true}],"published":"2026-12-29T00:00:00Z","future":{"nested":true}}),
        ),
        (
            "milvus",
            request(
                "milvus",
                json!([]),
                json!({"kind":"milvus","dynamic":true,"fields":[{"name":"id","dataType":"Int64","nullable":false},{"name":"embedding","dataType":"FloatVector","nullable":false,"dimension":3},{"name":"half","dataType":"Float16Vector","nullable":true,"dimension":3},{"name":"bits","dataType":"BinaryVector","nullable":true,"dimension":8},{"name":"sparse","dataType":"SparseFloatVector","nullable":true},{"name":"tags","dataType":"Array","elementType":"VarChar","nullable":true}]}),
            ),
            json!({"id":-1,"embedding":[1.0,0.5,0.0],"half":[15360,0,0],"bits":[128],"sparse":{"2":0.5},"tags":["a",null],"future":42}),
        ),
    ];
    let src = temp.0.join("src");
    fs::create_dir(&src).unwrap();
    let mut lib = String::new();
    for (provider, request, sample) in fixtures {
        generate(&request, &src.join(provider), false, false).unwrap();
        lib += &format!("pub mod {provider};\n#[test] fn {provider}_roundtrip() {{ let original: serde_json::Value=serde_json::from_str({:?}).unwrap(); let model: {provider}::items::Items=serde_json::from_value(original.clone()).unwrap(); assert_eq!(serde_json::to_value(model).unwrap(),original); }}\n", sample.to_string());
    }
    fs::write(src.join("lib.rs"), lib).unwrap();
    fs::write(temp.0.join("Cargo.toml"),"[package]\nname=\"orm_model_compile_check\"\nversion=\"0.0.0\"\nedition=\"2024\"\n[dependencies]\nserde={version=\"1\",features=[\"derive\"]}\nserde_json=\"1\"\nchrono={version=\"0.4\",features=[\"serde\"]}\nuuid={version=\"1\",features=[\"serde\"]}\nrust_decimal={version=\"1\",features=[\"serde\"]}\n").unwrap();
    let result = Command::new("cargo")
        .args(["test", "--offline", "--manifest-path"])
        .arg(temp.0.join("Cargo.toml"))
        .arg("--target-dir")
        .arg(PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/models-smoke"))
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "{}\n{}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
}

#[test]
fn models_cli_preview_and_regeneration_protect_files() {
    let temp = Temp::new();
    let request_path = temp.0.join("request.json");
    fs::write(&request_path, json!({"formatVersion":1,"provider":"sqlite","schema":"main","tables":[{"name":"items","columns":[col("id","INTEGER",false)]}]}).to_string()).unwrap();
    let run = |args: &[&str]| {
        Command::new(env!("CARGO_BIN_EXE_rust_orm_gen"))
            .arg("models")
            .arg("--request")
            .arg(&request_path)
            .args(args)
            .env_remove("DATABASE_URL")
            .output()
            .unwrap()
    };
    let preview = run(&["--preview"]);
    assert!(
        preview.status.success(),
        "{}",
        String::from_utf8_lossy(&preview.stderr)
    );
    let files: Value = serde_json::from_slice(&preview.stdout).unwrap();
    assert!(files["items.rs"].as_str().unwrap().contains("pub id: i64"));
    let output = temp.0.join("out");
    let dir = output.to_str().unwrap();
    assert!(run(&["--output", dir]).status.success());
    assert!(run(&["--output", dir, "--check"]).status.success());
    let changed = output.join("items.rs");
    fs::write(&changed, "// user code\n").unwrap();
    assert!(!run(&["--output", dir]).status.success());
    assert!(!run(&["--output", dir, "--check"]).status.success());
    assert_eq!(fs::read_to_string(&changed).unwrap(), "// user code\n");
    fs::write(output.join("manual.rs"), "// unrelated code\n").unwrap();
    fs::write(
        &changed,
        format!(
            "{}// edited\n",
            files["items.rs"].as_str().unwrap().lines().next().unwrap()
        ),
    )
    .unwrap();
    assert!(run(&["--output", dir, "--force"]).status.success());
    assert_eq!(
        fs::read_to_string(changed).unwrap(),
        files["items.rs"].as_str().unwrap()
    );
    assert_eq!(
        fs::read_to_string(output.join("manual.rs")).unwrap(),
        "// unrelated code\n"
    );
    assert!(!run(&["--preview", "--output", dir]).status.success());
    assert!(!run(&["--output", dir, "--check", "--force"])
        .status
        .success());
}

#[test]
fn unknown_types_collisions_and_wrong_record_schemas_fail_before_writes() {
    for r in [
        request("sqlite", json!([col("x", "untyped", false)]), Value::Null),
        request(
            "duckdb",
            json!([col("x", "DECIMAL(38,2)", false)]),
            Value::Null,
        ),
        request("qdrant", json!([]), json!({"kind":"chroma","dimension":3})),
        request(
            "sqlite",
            json!([col("a-b", "TEXT", false), col("a b", "TEXT", false)]),
            Value::Null,
        ),
        request(
            "weaviate",
            json!([]),
            json!({"kind":"weaviate","fields":[{"name":"x","dataTypes":[format!("text{}","[]".repeat(1000))]}]}),
        ),
    ] {
        assert!(compile(&r).is_err());
    }
}

#[test]
fn crud_uses_declared_keys_and_refuses_unsafe_codecs_or_module_collisions() {
    let mut r = request(
        "sqlite",
        json!([
            col("key", "INTEGER", false),
            col("key suffix", "TEXT", true)
        ]),
        Value::Null,
    );
    r.crud = true;
    r.tables[0].primary_key = vec!["key".into()];
    let files = compile(&r).unwrap();
    assert!(
        files["items_crud.rs"].contains("WHERE \"key\" = ?".escape_debug().to_string().as_str())
    );
    assert!(files["items_crud.rs"].contains(".bind(&entity.key_suffix).bind(&key.key)"));
    r.tables[0].primary_key.clear();
    let files = compile(&r).unwrap();
    assert!(!files["items_crud.rs"].contains("pub async fn delete"));
    let mut auto = request(
        "milvus",
        json!([]),
        json!({"kind":"milvus","autoId":true,"dynamic":false,"fields":[{"name":"id","dataType":"Int64","nullable":false,"primaryKey":true}]}),
    );
    auto.crud = true;
    assert!(compile(&auto).unwrap_err().to_string().contains("auto-ID"));
    let mut collision:Request=serde_json::from_value(json!({"formatVersion":1,"provider":"sqlite","crud":true,"schema":"main","tables":[{"name":"items","columns":[col("id","INTEGER",false)]},{"name":"items_crud","columns":[col("id","INTEGER",false)]}]})).unwrap();
    assert!(compile(&collision).is_err());
    collision.crud = false;
    assert!(compile(&collision).is_ok());
}

#[test]
fn application_support_is_emitted_only_for_relational_crud() {
    for provider in ["duckdb", "mariadb", "sqlite"] {
        let mut r = request(provider, json!([col("id", "INTEGER", false)]), Value::Null);
        assert!(!compile(&r).unwrap().contains_key("__orm_db.rs"));
        r.crud = true;
        let files = compile(&r).unwrap();
        assert!(files["mod.rs"].contains("pub fn table_items("));
        assert!(files["__orm_db.rs"].contains("pub struct AppContext"));
        assert!(files["items_crud.rs"].contains("impl __db::FromRow"));
        assert!(!files["items_crud.rs"].contains("pub struct ItemsKey"));
    }
    let mut r = request(
        "qdrant",
        json!([]),
        json!({"kind":"qdrant","single":false,"vectors":{"default":{"dimension":3,"multi":false}},"sparse":[]}),
    );
    r.crud = true;
    let files = compile(&r).unwrap();
    assert!(!files.contains_key("__orm_db.rs"));
    assert!(files.contains_key("__orm_http.rs"));
}
