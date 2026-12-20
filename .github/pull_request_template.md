## Problem and result

Describe the concrete problem and resulting behavior. Cite the milestone, relevant UI/AC IDs, and ADRs.

## Ownership review

- [ ] Checked changed files against the [feature map](../docs/development/repository-layout.md#feature-map). Explained new boundaries and updated the policy and map where applicable.
- [ ] Checked for brewing decisions in routes or adapters, reusable controls in screens, and unrelated workflows sharing one module.

## Validation

List checks actually run and material checks still unverified.

- [ ] Ran `python3 scripts/pre_pr.py` after the last source edit.
- [ ] Verified the current report with `python3 scripts/pre_pr.py --verify-report`.
- [ ] Disclosed skipped PostgreSQL/authentication coverage and remaining container/deployment checks.

## Operational impact

Describe schema/configuration changes, secret handling, compatibility, and rollback implications where applicable.
