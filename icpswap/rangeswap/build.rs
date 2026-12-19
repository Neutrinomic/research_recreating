use cdk_rsx_takt_generator::{build_workflows, workflow};

fn main() -> Result<(), Box<dyn std::error::Error>> {
    build_workflows([
        workflow!("design/swap.takt.json").scope("crate::workflows::swap"),
        workflow!("design/payment.takt.json").scope("crate::workflows::payment"),
    ])?;
    Ok(())
}
