use cdk_rsx_takt_generator::{build_workflows, workflow};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    println!("cargo::rustc-check-cfg=cfg(civic_graph)");
    println!("cargo::rerun-if-env-changed=CDK_RSX_GRAPH_HELPER");
    if std::env::var_os("CDK_RSX_GRAPH_HELPER").is_some() {
        println!("cargo::rustc-cfg=civic_graph");
    }
    build_workflows([
        workflow!("src/workflows/payment/payment.takt.json"),
        workflow!("src/workflows/settlement/settlement.takt.json"),
        workflow!("src/workflows/upgrade/upgrade.takt.json"),
        workflow!("src/workflows/return_app/return_app.takt.json"),
    ])?;
    Ok(())
}
