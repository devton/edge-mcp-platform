## edge-mcp-platform.workflow.go-to-market

### Goal

Position and sell the platform from what it really does, by running the open-source `sales-machine-scaffold` skill on the
project and wiring its outputs into the product (landing story, onboarding, the agents' sales routines).

### Scope

- Applies to: positioning, the landing page narrative, the 6-stage sales machine, growth loops, and the sales manual.
- Does not cover: building features. Every claim must point to something that already works.

### Triggers

- "how do we sell this", "landing page story", "positioning", "sales machine"

### Inputs

- The project's code and docs, and a `sales-machine/config.json` (the scaffold's `setup` creates it)

### Invariants

- Install the module unchanged (`npx skills add devton/sales-machine-scaffold`, or a git submodule pinned to one commit).
  Its workflows run as written.
- Every claim on a page or in an article traces to a feature that is live. Mark planned features as such.
- Recurring sales work becomes scheduled agent routines on the platform itself (the Clock DO plus Workflows). It never runs on a second
  scheduler.
- Publishing outside the project and sending to prospects are decisions for the owner.

### Procedure

1. Run the scaffold's steps in its default order: `setup`, `explore`, `position`, `machine`, `loops`, `article-ideas`, `landing`,
   `manual`, `system-spec`, `report`.
2. Map each of the 6 stages to the platform routine or pipeline that feeds it, or mark the stage `future`.
3. Turn `landing` into the home page story with the `frontend` contract, using real screens of the product.
4. Turn the `system-spec` output (the HCL description of the machine's agents and routines) into tenant roles and policy rules
   with `access-policy`.

### Outputs

- `sales-machine/**` (the scaffold's own files), a stage-to-feeder table, and the home narrative.

### Review gate

- [ ] The scaffold's own review gates pass.
- [ ] Each stage has a feeder or is marked `future`.
- [ ] No customer name and no unverifiable claim appears in public copy.

### References

- Parent: [../SKILL.md](../../SKILL.md). Module: https://github.com/devton/sales-machine-scaffold
