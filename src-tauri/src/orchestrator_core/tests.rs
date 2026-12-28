use super::restart_tests::finished_job;
use super::worker::{first_turn_for, first_turn_text};
use super::*;

#[test]
fn a_burst_of_changes_reaches_the_observer_as_a_few_snapshots_ending_in_the_latest() {
    let core = Core::default();
    let seen = Arc::new(Mutex::new(Vec::<Value>::new()));
    let recorder = Arc::clone(&seen);
    core.set_observer(Arc::new(move |snapshot| {
        recorder.lock().expect("seen").push(snapshot);
    }));

    // After a quiet spell the first change goes out at once, not a window later.
    let started = Instant::now();
    core.set_concurrency_limit(2);
    while seen.lock().expect("seen").is_empty() && started.elapsed() < Duration::from_secs(5) {
        thread::sleep(Duration::from_millis(5));
    }
    assert!(
        started.elapsed() < SNAPSHOT_EVERY,
        "the first change waited for the window"
    );

    for round in 0..200 {
        core.set_concurrency_limit(1 + round % 16);
    }
    core.set_concurrency_limit(7);

    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let latest = seen.lock().expect("seen").last().cloned();
        if latest.is_some_and(|snapshot| snapshot["concurrencyLimit"] == json!(7)) {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "the latest change never reached the observer"
        );
        thread::sleep(Duration::from_millis(10));
    }
    let delivered = seen.lock().expect("seen").len();
    assert!(delivered < 20, "{delivered} snapshots for 202 changes");
}

#[test]
fn a_first_turn_carries_the_rules_then_the_task() {
    let text = first_turn_text("<alethe-rules>\nR\n</alethe-rules>\n\n", "do the thing");
    assert!(text.starts_with("<alethe-rules>"), "{text}");
    assert!(text.contains("<task>\ndo the thing\n</task>"), "{text}");
}

#[test]
fn without_rules_the_first_turn_is_just_the_task() {
    assert_eq!(first_turn_text("", "do the thing"), "do the thing");
}

fn two_sets() -> Vec<RuleSet> {
    vec![
        RuleSet {
            id: GENERAL_ID.into(),
            name: "General".into(),
            text: "always this".into(),
            when: String::new(),
        },
        RuleSet {
            id: "backend".into(),
            name: "Backend".into(),
            text: "server side".into(),
            when: String::new(),
        },
    ]
}

/// Creates the job the way a planner does, so the test reads the `rules_name` the tool actually
/// recorded instead of one it wrote itself. No launcher is registered: the job is created and
/// then settles as unlaunchable, which leaves exactly the record the spawn path composes from.
fn delegate(core: &Core, rules: Option<&str>) {
    let mut arguments = Map::new();
    arguments.insert("cwd".into(), json!(std::env::temp_dir().to_string_lossy()));
    arguments.insert("tasks".into(), json!(["do the thing"]));
    if let Some(name) = rules {
        arguments.insert("rules".into(), json!(name));
    }
    dispatch_tool(core, "alethe_delegate", &arguments, None).expect("the call is accepted");
}

/// The same composition `spawn_worker` performs, over the same stored job.
fn first_turn_of(core: &Core) -> String {
    let sets = core.rule_sets();
    let inner = guard(&core.inner);
    let job = inner.jobs.values().next().expect("the delegated job");
    first_turn_for(&sets, job)
}

#[test]
fn a_delegated_job_is_handed_its_named_set_and_the_general_one() {
    let core = Core::default();
    core.set_rule_sets(two_sets());
    delegate(&core, Some("backend"));

    let text = first_turn_of(&core);
    assert!(text.starts_with("<alethe-rules>"), "{text}");
    // Order is part of the contract (design §6): the general rules come first, so a named
    // set that contradicts them reads as the narrower rule, not a correction out of nowhere.
    let general = text
        .find("always this")
        .expect("the general set travels too");
    let named = text.find("server side").expect("the named set is there");
    assert!(general < named, "general comes first: {text}");
    assert!(
        text.contains("the repository wins"),
        "the precedence line: {text}"
    );
    assert!(text.contains("<task>\ndo the thing\n</task>"), "{text}");
}

#[test]
fn a_job_delegated_without_a_set_is_handed_the_general_rules() {
    let core = Core::default();
    core.set_rule_sets(two_sets());
    delegate(&core, None);

    let text = first_turn_of(&core);
    assert!(text.contains("always this"), "{text}");
    assert!(!text.contains("server side"), "nothing was named: {text}");
}

#[test]
fn a_set_deleted_while_the_job_waited_costs_the_set_and_not_the_general_rules() {
    // The window `alethe_delegate`'s check cannot cover: the name was valid when the planner
    // called, and the person edited the list while the job sat in the queue.
    let core = Core::default();
    core.set_rule_sets(two_sets());
    delegate(&core, Some("Backend"));
    core.set_rule_sets(vec![RuleSet {
        id: GENERAL_ID.into(),
        name: "General".into(),
        text: "always this".into(),
        when: String::new(),
    }]);

    let text = first_turn_of(&core);
    assert!(
        text.contains("always this"),
        "the general rules survive the miss: {text}"
    );
    assert!(
        text.contains("the repository wins"),
        "a real block, not a fragment: {text}"
    );
    assert!(text.contains("<task>\ndo the thing\n</task>"), "{text}");
    assert_eq!(
        core.snapshot()["jobs"][0]["rules"],
        json!("Backend"),
        "the job still records what was requested"
    );
}

/// Delegates through the tool as a planner does, in a folder that exists.
fn delegate_call(core: &Core, arguments: Value) -> Result<Value, String> {
    let mut map = arguments.as_object().cloned().unwrap_or_default();
    map.insert("cwd".into(), json!(std::env::temp_dir().to_string_lossy()));
    dispatch_tool(core, "alethe_delegate", &map, None)
}

fn job_titles(core: &Core) -> Vec<Value> {
    core.snapshot()["jobs"]
        .as_array()
        .expect("jobs")
        .iter()
        .map(|job| job["title"].clone())
        .collect()
}

#[test]
fn a_lone_worker_takes_the_batch_label_as_its_name() {
    let core = Core::default();
    delegate_call(
        &core,
        json!({ "tasks": ["do the thing"], "label": "fix the parser" }),
    )
    .expect("accepted");
    assert_eq!(job_titles(&core), vec![json!("fix the parser")]);
}

#[test]
fn a_batch_without_names_leaves_its_workers_unnamed() {
    let core = Core::default();
    delegate_call(&core, json!({ "tasks": ["a", "b"], "label": "batch" })).expect("accepted");
    assert_eq!(job_titles(&core), vec![Value::Null, Value::Null]);
}

#[test]
fn each_worker_takes_its_own_name_and_a_blank_one_counts_as_missing() {
    let core = Core::default();
    delegate_call(
        &core,
        json!({ "tasks": ["a", "b", "c"], "titles": ["  Parser  ", "", "Lexer"] }),
    )
    .expect("accepted");
    assert_eq!(
        job_titles(&core),
        vec![json!("Parser"), Value::Null, json!("Lexer")]
    );
}

#[test]
fn a_titles_list_of_the_wrong_length_is_refused_before_anything_is_created() {
    let core = Core::default();
    let error = delegate_call(
        &core,
        json!({ "tasks": ["a", "b"], "titles": ["only one"] }),
    )
    .expect_err("refused");
    assert!(error.contains("got 1 for 2 tasks"), "{error}");
    assert!(delegate_call(&core, json!({ "tasks": ["a"], "titles": "named" })).is_err());
    let inner = guard(&core.inner);
    assert!(inner.jobs.is_empty());
    assert_eq!(inner.job_counter, 0);
    assert_eq!(inner.run_counter, 0);
}

#[test]
fn a_restored_lone_worker_takes_its_batch_label_and_a_batch_of_several_stays_unnamed() {
    let dir = std::env::temp_dir().join(format!("alethe-names-{}", std::process::id()));
    std::fs::create_dir_all(&dir).expect("temp dir");
    let path = dir.join("orchestrator.json");
    let record = |id: &str, run: &str, label: &str| {
        json!({
            "id": id,
            "runId": run,
            "runLabel": label,
            "spec": "a task",
            "cwd": "C:/repo",
            "status": STATUS_DONE
        })
    };
    let saved = json!({
        "version": 2,
        "jobs": [
            record("job-01", "run-01", "fix the parser"),
            record("job-02", "run-02", "two workers"),
            record("job-03", "run-02", "two workers"),
        ]
    });
    std::fs::write(&path, saved.to_string()).expect("store");
    let core = Core::default();
    core.set_store(path);
    core.restore();
    assert_eq!(
        job_titles(&core),
        vec![json!("fix the parser"), Value::Null, Value::Null]
    );
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn a_finished_workers_whole_report_is_read_back_and_the_live_summary_stays_short() {
    let core = Core::default();
    let report = "x".repeat(5000);
    let mut inner = guard(&core.inner);
    for (id, written, reply) in [
        ("job-07", report.as_str(), ""),
        ("job-08", "", "still going"),
    ] {
        inner.jobs.insert(
            id.into(),
            Job {
                id: id.into(),
                report: written.into(),
                reply: reply.into(),
                turn: 3,
                ..finished_job(None, "\"never\"", None)
            },
        );
        inner.order.push(id.into());
    }
    drop(inner);

    assert_eq!(core.job_report("job-07").expect("report"), report);
    assert_eq!(core.job_report("job-08").expect("reply"), "still going");
    assert!(core.job_report("job-99").is_err());
    assert_eq!(core.snapshot()["jobs"][0]["turn"], json!(3));
    assert_eq!(
        core.snapshot()["jobs"][0]["summary"]
            .as_str()
            .expect("summary")
            .chars()
            .count(),
        1200
    );
}
