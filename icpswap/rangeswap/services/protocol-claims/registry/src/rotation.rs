//! Record a completed pool upgrade. No installer, status or history bytes are
//! accepted from the caller. Missing or truncated evidence leaves the old pin.
use crate::{
    book::{rotation::*, *},
    management, record, root,
};
use candid::{DecoderConfig, encode_one};
use cdk_rsx::{Principal, api, call::Call, wire};
use ic_management_canister_types::{
    CanisterInfoArgs, CanisterInfoResult, ChangeDetails, ChangeOrigin, CodeDeploymentMode,
};

async fn history(pool: Principal) -> Option<CanisterInfoResult> {
    let args = encode_one(CanisterInfoArgs {
        canister_id: pool,
        num_requested_changes: Some(20),
    })
    .ok()?;
    let result = Call::bounded_wait(Principal::management_canister(), "canister_info")
        .change_timeout(30)
        .with_response_limits(wire::Limits {
            bytes: 64 * 1024,
            ..wire::DEFAULT_LIMITS
        })
        .take_raw_args(args)
        .await
        .ok()?;
    let mut limits = DecoderConfig::new();
    limits
        .set_decoding_quota(512 * 1024)
        .set_max_header_len(16 * 1024)
        .set_max_type_len(512)
        .set_skipping_quota(256 * 1024)
        .set_full_error_message(false);
    candid::utils::decode_one_with_config(&result.into_bytes(), &limits).ok()
}

fn actor(origin: ChangeOrigin) -> Principal {
    match origin {
        ChangeOrigin::FromUser(x) => x.user_id,
        ChangeOrigin::FromCanister(x) => x.canister_id,
    }
}

// Work backwards through at most five contiguous approved deployments.
// Only controller setup *before* admission may be skipped. Missing or
// conflicting events leave the original pin and activation unchanged.
fn lineage(
    info: CanisterInfoResult,
    registry: Principal,
    governance: Principal,
    admitted: u64,
    r: RequestPin,
    before: u64,
) -> Option<(Evidence, Trail)> {
    if info.module_hash.as_deref() != Some(&r.to[..])
        || info.controllers.len() != 2
        || registry == governance
        || !info.controllers.contains(&registry)
        || !info.controllers.contains(&governance)
    {
        return None;
    }
    let mut changes = info.recent_changes.into_iter().rev();
    let upgrade = changes.next()?;
    let ChangeDetails::CodeDeployment(code) = upgrade.details? else {
        return None;
    };
    let issuer = actor(upgrade.origin);
    if code.mode != CodeDeploymentMode::Upgrade
        || code.module_hash != r.to
        || issuer != governance
        || upgrade.timestamp_nanos <= admitted
        || upgrade.canister_version > before
    {
        return None;
    }
    let mut prior: Option<Hop> = None;
    let mut middle = Vec::new();
    let (mut base, mut next) = (r.from, r.to);
    let mut version = upgrade.canister_version;
    let mut timestamp = upgrade.timestamp_nanos;
    for prev in changes {
        if prev.canister_version >= version {
            return None;
        }
        if prev.timestamp_nanos >= admitted {
            let ChangeDetails::CodeDeployment(earlier) = prev.details? else {
                return None;
            };
            if middle.len() >= 3
                || earlier.mode != CodeDeploymentMode::Upgrade
                || earlier.module_hash != base
                || actor(prev.origin) != governance
                || prev.timestamp_nanos == admitted
                || prev.timestamp_nanos >= timestamp
            {
                return None;
            }
            let h = Hop {
                hash: base,
                at: prev.timestamp_nanos,
                version: prev.canister_version,
                by: governance,
            };
            if prior.is_none() {
                prior = Some(h);
            } else {
                middle.push(h);
            }
            (base, next) = (anchor(base, next)?, base);
            version = prev.canister_version;
            timestamp = prev.timestamp_nanos;
            continue;
        }
        match prev.details? {
            ChangeDetails::ControllersChange(_) => continue,
            ChangeDetails::CodeDeployment(old)
                if old.mode != CodeDeploymentMode::Reinstall && old.module_hash == base =>
            {
                let link = prior.map(|h| {
                    (
                        Link {
                            initial_hash: base,
                            initial_at: prev.timestamp_nanos,
                            initial_version: prev.canister_version,
                            prior_version: h.version,
                            prior_by: h.by,
                        },
                        middle,
                    )
                });
                return Some((
                    Evidence {
                        checked: Checked {
                            id: r.pool,
                            hash: r.to,
                            governance,
                        },
                        prior_hash: r.from,
                        prior_at: prior.map_or(prev.timestamp_nanos, |h| h.at),
                        upgraded_at: upgrade.timestamp_nanos,
                        upgraded_by: issuer,
                        deployed_version: upgrade.canister_version,
                        before,
                        after: 0,
                        activation: 0,
                    },
                    link,
                ));
            }
            _ => return None,
        }
    }
    None
}

#[cdk_rsx::update]
async fn record_pool_upgrade(
    creation: u64,
    pool: Principal,
    from: Vec<u8>,
    to: Vec<u8>,
    revision: u16,
) -> u8 {
    let caller = api::msg_caller();
    let (Ok(from), Ok(to)) = (from.try_into(), to.try_into()) else {
        return INVALID;
    };
    let r = RequestPin {
        revision,
        creation,
        pool,
        from,
        to,
    };
    let auth = || Authority {
        caller,
        controller: api::is_controller(&caller),
    };
    let check = || {
        if cdk_rsx::dispatch::is_paused() {
            return Err(BUSY);
        }
        root::read(|a| a.book().check_upgrade(auth(), r))
    };
    let (governance, admitted) = match check() {
        Ok(facts) => facts,
        Err(code) => return code,
    };
    let Some(before) = management::status(pool, governance).await else {
        return DISABLED;
    };
    if before.module_hash.as_deref() != Some(&to[..]) {
        return DISABLED;
    }
    if let Err(code) = check() {
        return code;
    }
    let Some(info) = history(pool).await else {
        return DISABLED;
    };
    let Some((mut evidence, link)) = lineage(
        info,
        api::canister_self(),
        governance,
        admitted,
        r,
        before.version,
    ) else {
        return DISABLED;
    };
    if let Err(code) = check() {
        return code;
    }
    let active = Call::bounded_wait(pool, "registry_status")
        .change_timeout(30)
        .with_arg(creation)
        .await
        .ok()
        .and_then(|v| v.wire::<u8>().ok());
    if active != Some(1) {
        return DISABLED;
    }
    evidence.activation = creation;
    if let Err(code) = check() {
        return code;
    }
    let Some(after) = management::status(pool, governance).await else {
        return DISABLED;
    };
    if after.module_hash.as_deref() != Some(&to[..]) {
        return DISABLED;
    }
    // registry_status is one replicated query. Any additional pool turn
    // invalidates this observation. The reducer revalidates the local guards.
    evidence.after = after.version;
    record(match link {
        Some((chain, hops)) => match hops.as_slice() {
            [] => Action::RecordLinkedUpgrade(auth(), r, evidence, chain),
            [hop] => Action::RecordTrailUpgrade(auth(), r, evidence, chain, *hop),
            [first, second] => {
                Action::RecordSeriesUpgrade(auth(), r, evidence, chain, [*first, *second])
            }
            [first, second, third] => {
                Action::RecordChainUpgrade(auth(), r, evidence, chain, [*first, *second, *third])
            }
            _ => return DISABLED,
        },
        None => Action::RecordUpgrade(auth(), r, evidence),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use CodeDeploymentMode::{Install, Reinstall, Upgrade};
    use ic_management_canister_types::{Change, CodeDeploymentRecord, FromUserRecord};

    #[test]
    fn only_a_verified_transition_from_the_active_image_is_admissible() {
        for target in [
            crate::observation::CANDIDATE8,
            crate::observation::CANDIDATE9,
            crate::observation::UPGRADE89,
            crate::observation::UPGRADE910,
            crate::observation::UPGRADE1011,
            crate::observation::UPGRADE911,
            crate::observation::UPGRADE1112,
            crate::observation::UPGRADE101112,
            crate::observation::UPGRADE91112,
            crate::observation::UPGRADE1213,
            crate::observation::UPGRADE111213,
            crate::observation::UPGRADE10111213,
            crate::observation::UPGRADE9111213,
            crate::observation::CANDIDATE14,
            crate::observation::CANDIDATE15,
            crate::observation::UPGRADE121314,
            crate::observation::UPGRADE11121314,
            crate::observation::UPGRADE1011121314,
            crate::observation::UPGRADE911121314,
        ] {
            check_lineage(target);
        }
    }
    fn check_lineage(target: [u8; 32]) {
        let p = |n| Principal::from_slice(&[n, 1]);
        let r = RequestPin {
            creation: 5,
            revision: 1,
            pool: p(13),
            from: match target {
                crate::observation::UPGRADE89 => crate::observation::CANDIDATE8,
                crate::observation::UPGRADE910 => crate::observation::CANDIDATE9,
                crate::observation::UPGRADE1011 => crate::observation::CANDIDATE10,
                crate::observation::UPGRADE911 => crate::observation::UPGRADE910,
                crate::observation::UPGRADE1112 => crate::observation::CANDIDATE11,
                crate::observation::UPGRADE101112 => crate::observation::UPGRADE1011,
                crate::observation::UPGRADE91112 => crate::observation::UPGRADE911,
                crate::observation::UPGRADE1213 => crate::observation::CANDIDATE12,
                crate::observation::UPGRADE111213 => crate::observation::UPGRADE1112,
                crate::observation::UPGRADE10111213 => crate::observation::UPGRADE101112,
                crate::observation::UPGRADE9111213 => crate::observation::UPGRADE91112,
                crate::observation::CANDIDATE15 => crate::observation::CANDIDATE14,
                crate::observation::CANDIDATE14 => crate::observation::CANDIDATE13,
                crate::observation::UPGRADE121314 => crate::observation::UPGRADE1213,
                crate::observation::UPGRADE11121314 => crate::observation::UPGRADE111213,
                crate::observation::UPGRADE1011121314 => crate::observation::UPGRADE10111213,
                crate::observation::UPGRADE911121314 => crate::observation::UPGRADE9111213,
                _ => [5; 32],
            },
            to: target,
        };
        let deployment = |mode, hash: [u8; 32], n| Change {
            timestamp_nanos: n,
            canister_version: n,
            origin: ChangeOrigin::FromUser(FromUserRecord { user_id: p(1) }),
            details: Some(ChangeDetails::CodeDeployment(CodeDeploymentRecord {
                mode,
                module_hash: hash.to_vec(),
            })),
        };
        let valid = CanisterInfoResult {
            controllers: vec![p(1), p(2)],
            module_hash: Some(r.to.to_vec()),
            total_num_changes: 2,
            recent_changes: vec![deployment(Install, r.from, 2), deployment(Upgrade, r.to, 8)],
        };
        let check = |x| lineage(x, p(2), p(1), 5, r, 9);
        assert!(check(valid.clone()).is_some());
        if r.to == crate::observation::UPGRADE9111213 {
            use crate::observation::{CANDIDATE9, UPGRADE910, UPGRADE911};
            let mut chain = valid.clone();
            chain.recent_changes = vec![
                deployment(Install, CANDIDATE9, 2),
                deployment(Upgrade, UPGRADE910, 6),
                deployment(Upgrade, UPGRADE911, 7),
                deployment(Upgrade, r.from, 8),
                deployment(Upgrade, r.to, 9),
            ];
            chain.total_num_changes = 5;
            let (ev, link) = check(chain.clone()).unwrap();
            let (link, middle) = link.unwrap();
            assert_eq!(link.initial_hash, CANDIDATE9);
            assert_eq!(middle.len(), 2);
            assert_eq!((middle[0].hash, middle[1].hash), (UPGRADE911, UPGRADE910));
            assert_eq!(
                (
                    link.initial_at,
                    middle[1].at,
                    middle[0].at,
                    ev.prior_at,
                    ev.upgraded_at
                ),
                (2, 6, 7, 8, 9)
            );
            // The very first predecessor can itself be upgraded before
            // enrollment. In this case only the shorter chain is relevant.
            let mut later_enrollment = chain.clone();
            later_enrollment.recent_changes[1].timestamp_nanos = 4;
            let (_, shorter) = check(later_enrollment).unwrap();
            let (origin, steps) = shorter.unwrap();
            assert_eq!(origin.initial_hash, UPGRADE910);
            assert_eq!(steps.len(), 1);
            for i in 0..5 {
                let mut missing = chain.clone();
                missing.recent_changes.remove(i);
                assert!(check(missing).is_none());
                let mut unknown = chain.clone();
                unknown.recent_changes[i].details = None;
                assert!(check(unknown).is_none());
                if i == 0 {
                    continue;
                }
                // Only events from the admission anchor forward are
                // relevant. A matching earlier install is not an upgrade.
                let mut doubled = chain.clone();
                doubled
                    .recent_changes
                    .insert(i, chain.recent_changes[i].clone());
                assert!(check(doubled).is_none());
                let mut wrong = chain.clone();
                wrong.recent_changes[i].origin =
                    ChangeOrigin::FromUser(FromUserRecord { user_id: p(7) });
                assert!(check(wrong).is_none());
                let mut swapped = chain.clone();
                swapped.recent_changes.swap(i - 1, i);
                assert!(check(swapped).is_none());
                let mut stale = chain.clone();
                stale.recent_changes[i].canister_version =
                    chain.recent_changes[i - 1].canister_version;
                assert!(check(stale).is_none());
                let mut overlap = chain.clone();
                overlap.recent_changes[i].timestamp_nanos =
                    chain.recent_changes[i - 1].timestamp_nanos.max(5);
                assert!(check(overlap).is_none());
                let mut crossed = chain.clone();
                crossed.recent_changes[i].details = chain.recent_changes[i - 1].details.clone();
                assert!(check(crossed).is_none());
            }
        }
        // Every supported route may also start from a later admitted
        // image. Derive every admissible two-intermediate combination.
        if let Some((middle, initial)) = anchor(r.from, r.to)
            .and_then(|middle| anchor(middle, r.from).map(|base| (middle, base)))
        {
            let mut chain = valid.clone();
            chain.recent_changes = vec![
                deployment(Install, initial, 2),
                deployment(Upgrade, middle, 6),
                deployment(Upgrade, r.from, 7),
                deployment(Upgrade, r.to, 8),
            ];
            chain.total_num_changes = 4;
            let (e, l) = check(chain.clone()).unwrap();
            let (l, mid) = l.unwrap();
            assert_eq!(mid.len(), 1);
            let h = mid[0];
            assert_eq!(
                (l.initial_at, h.at, e.prior_at, e.upgraded_at),
                (2, 6, 7, 8)
            );
            for fault in 0..11 {
                let mut x = chain.clone();
                let c = &mut x.recent_changes;
                match fault {
                    0 => {
                        c.remove(0);
                    }
                    1 => {
                        c.remove(1);
                    }
                    2 => c[0] = deployment(Install, r.from, 2),
                    3 => c[1].origin = ChangeOrigin::FromUser(FromUserRecord { user_id: p(7) }),
                    4 => c[1].canister_version = 2,
                    5 => c[1].canister_version = 7,
                    6 => c[1].timestamp_nanos = 5,
                    7 => c[1].timestamp_nanos = 7,
                    8 => c[1] = deployment(Install, middle, 6),
                    9 => c[1] = deployment(Reinstall, middle, 6),
                    _ => c.insert(
                        2,
                        Change {
                            details: None,
                            ..deployment(Upgrade, r.from, 7)
                        },
                    ),
                }
                assert!(check(x).is_none(), "bad earliest deployment {fault}");
            }
        }
        if let Some(initial) = anchor(r.from, r.to) {
            let mut chain = valid.clone();
            chain.recent_changes = vec![
                deployment(Install, initial, 2),
                deployment(Upgrade, r.from, 6),
                deployment(Upgrade, r.to, 8),
            ];
            chain.total_num_changes = 3;
            let (e, l) = check(chain.clone()).unwrap();
            let (l, mid) = l.unwrap();
            assert!(mid.is_empty());
            assert_eq!(l.initial_hash, initial);
            assert_eq!((l.initial_at, e.prior_at, e.upgraded_at), (2, 6, 8));
            for fault in 0..13 {
                let mut x = chain.clone();
                let c = &mut x.recent_changes;
                match fault {
                    0 => {
                        c.remove(0);
                    }
                    1 => c[0] = deployment(Reinstall, initial, 2),
                    2 => c[0] = deployment(Install, r.from, 2),
                    3 => c[1].origin = ChangeOrigin::FromUser(FromUserRecord { user_id: p(7) }),
                    4 => c[1].canister_version = 2,
                    5 => c[1].canister_version = 8,
                    6 => c[1].timestamp_nanos = 5,
                    7 => c[1].timestamp_nanos = 8,
                    8 => c[1] = deployment(Install, r.from, 6),
                    9 => c[1] = deployment(Reinstall, r.from, 6),
                    10 => c.insert(2, deployment(Upgrade, r.from, 7)),
                    11 => c[1].details = Some(ChangeDetails::CodeUninstall),
                    _ => c.insert(
                        2,
                        Change {
                            details: None,
                            ..deployment(Upgrade, r.from, 7)
                        },
                    ),
                }
                assert!(check(x).is_none(), "bad intermediate {fault}");
            }
        }
        for case in 0..14 {
            let mut x = valid.clone();
            match case {
                0 => x.controllers.push(p(4)),
                1 => x.controllers[0] = p(3),
                2 => x.module_hash = Some(r.from.to_vec()),
                3 => {
                    x.recent_changes.remove(0);
                }
                4 => x.recent_changes[1] = deployment(Reinstall, r.to, 8),
                5 => x.recent_changes[1] = deployment(Upgrade, r.from, 8),
                6 => x.recent_changes[0] = deployment(Install, r.to, 2),
                7 => x.recent_changes[0].timestamp_nanos = 5,
                8 => x.recent_changes[1].timestamp_nanos = 5,
                9 => x.recent_changes[1].canister_version = 10,
                10 => {
                    x.recent_changes[1].origin =
                        ChangeOrigin::FromUser(FromUserRecord { user_id: p(7) })
                }
                11 => x.recent_changes[0].details = None,
                12 => x.recent_changes[0].details = Some(ChangeDetails::CodeUninstall),
                _ => x.recent_changes.insert(1, deployment(Upgrade, r.from, 6)),
            }
            assert!(check(x).is_none(), "evidence variant {case}");
        }
    }

    #[test]
    fn build15_checks_every_post_enrollment_deployment_on_all_seventeen_paths() {
        use crate::observation::*;
        let p = |n| Principal::from_slice(&[n, 1]);
        let routes: &[&[[u8; 32]]] = &[
            &[CANDIDATE13, CANDIDATE14, CANDIDATE15],
            &[CANDIDATE13, CANDIDATE14],
            &[CANDIDATE12, UPGRADE1213, UPGRADE121314],
            &[CANDIDATE11, UPGRADE1112, UPGRADE111213, UPGRADE11121314],
            &[
                CANDIDATE10,
                UPGRADE1011,
                UPGRADE101112,
                UPGRADE10111213,
                UPGRADE1011121314,
            ],
            &[
                CANDIDATE9,
                UPGRADE910,
                UPGRADE911,
                UPGRADE91112,
                UPGRADE9111213,
                UPGRADE911121314,
            ],
        ];
        let mut cases = 0;
        for &path in routes {
            let last = path.len() - 1;
            let r = RequestPin {
                creation: 5,
                revision: 1,
                pool: p(13),
                from: path[last - 1],
                to: path[last],
            };
            let check = |x| lineage(x, p(2), p(1), 5, r, 99);
            for start in 0..last {
                let info = CanisterInfoResult {
                    controllers: vec![p(1), p(2)],
                    module_hash: Some(r.to.to_vec()),
                    total_num_changes: (path.len() - start) as u64,
                    recent_changes: path[start..]
                        .iter()
                        .enumerate()
                        .map(|(i, hash)| Change {
                            timestamp_nanos: if i == 0 { 2 } else { 5 + i as u64 },
                            canister_version: 10 * (1 + i as u64),
                            origin: ChangeOrigin::FromUser(FromUserRecord { user_id: p(1) }),
                            details: Some(ChangeDetails::CodeDeployment(CodeDeploymentRecord {
                                mode: if i == 0 && start == 0 {
                                    Install
                                } else {
                                    Upgrade
                                },
                                module_hash: hash.to_vec(),
                            })),
                        })
                        .collect(),
                };
                let (e, trail) = check(info.clone()).unwrap();
                assert_eq!((e.prior_hash, e.checked.hash), (r.from, r.to));
                assert_eq!(e.deployed_version, 10 * info.total_num_changes);
                if start + 1 == last {
                    assert!(trail.is_none());
                    assert_eq!(e.prior_at, 2);
                } else {
                    let (l, hops) = trail.unwrap();
                    assert_eq!(
                        (l.initial_hash, l.initial_version, l.initial_at),
                        (path[start], 10, 2)
                    );
                    assert_eq!(l.prior_version, e.deployed_version - 10);
                    let expected = &path[start + 1..last - 1];
                    assert!(
                        hops.iter()
                            .map(|h| h.hash)
                            .eq(expected.iter().copied().rev())
                    );
                }
                for i in 0..info.recent_changes.len() {
                    let mut missing = info.clone();
                    missing.recent_changes.remove(i);
                    assert!(check(missing).is_none());
                    for fault in 0..if i == 0 { 3 } else { 8 } {
                        let mut changed = info.clone();
                        let entry = &mut changed.recent_changes[i];
                        let Some(ChangeDetails::CodeDeployment(code)) = &mut entry.details else {
                            unreachable!()
                        };
                        match fault {
                            0 => code.mode = Reinstall,
                            1 => code.module_hash[0] ^= 1,
                            2 => entry.details = None,
                            3 => code.mode = Install,
                            4 => {
                                entry.origin =
                                    ChangeOrigin::FromUser(FromUserRecord { user_id: p(2) })
                            }
                            5 => entry.timestamp_nanos = 5,
                            // Keep the first hop after enrollment when checking ties.
                            // Moving it before enrollment would make a valid shorter path.
                            6 if i == 1 && info.recent_changes.len() > 2 => {
                                entry.timestamp_nanos = info.recent_changes[2].timestamp_nanos
                            }
                            6 => entry.timestamp_nanos = info.recent_changes[i - 1].timestamp_nanos,
                            _ => {
                                entry.canister_version = info.recent_changes[i - 1].canister_version
                            }
                        }
                        assert!(
                            check(changed).is_none(),
                            "history {cases}, entry {i}, fault {fault}"
                        );
                    }
                }
                cases += 1;
            }
        }
        assert_eq!(cases, 17);
    }
}
