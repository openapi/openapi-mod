# openapi-mod — development targets.
#
#   make test-ux      Claude Code + the mod in fixtures/rust-hello, as on a
#                     first install: no saved token, no Openapi variables.
#   make test-ux FRESH=0   same, but keep the token from the last run.

ROOT    := $(abspath $(dir $(lastword $(MAKEFILE_LIST))))
FIXTURE := $(ROOT)/fixtures/rust-hello
UX      := $(ROOT)/.ux
FRESH   ?= 1

# Variables a first-time user would not have: the mod must ask for everything.
OPENAPI_VARS := OPENAPI_TOKEN OPENAPI_SANDBOX_TOKEN OPENAPI_KEY OPENAPI_SANDBOX_KEY \
                OPENAPI_USERNAME OPENAPI_EMAIL OPENAPI_MOD_ENV OPENAPI_MODEL
UNSET := $(foreach v,$(OPENAPI_VARS),-u $(v))

.PHONY: help test validate check ux-reset test-ux test-ux-classic test-cli clean

help:
	@echo "make test             offline tests (bridge, translation, CLI)"
	@echo "make validate         check the Claude Code mod"
	@echo "make check            both"
	@echo "make test-ux          try the mod as a first-time user, in fixtures/rust-hello"
	@echo "                      (FRESH=0 keeps the token from the last run)"
	@echo "make test-ux-classic  same, without the fullscreen layout (badge in the status line)"
	@echo "make test-cli         the openapi-claude launcher, in fixtures/rust-hello"
	@echo "make clean            remove .ux and the fixture's build output"

test:
	@cd $(ROOT) && node --test test/*.test.mjs

validate:
	@cd $(ROOT) && claude plugin validate .

check: test validate

$(UX):
	@mkdir -p $(UX)/config $(UX)/state

ux-reset:
	@if [ "$(FRESH)" = "1" ]; then rm -rf $(UX); fi
	@mkdir -p $(UX)/config $(UX)/state

# Fullscreen layout: the (>_) badge sits beside the prompt and takes clicks.
test-ux: ux-reset
	@echo "▶ Claude Code + openapi-mod in fixtures/rust-hello (first install: $(if $(filter 1,$(FRESH)),yes,no))"
	@echo "  Click (>_) at the bottom right, or type /openapi."
	@cd $(FIXTURE) && env $(UNSET) \
		OPENAPI_MOD_CONFIG_DIR=$(UX)/config \
		OPENAPI_MOD_STATE_DIR=$(UX)/state \
		CLAUDE_CODE_NO_FLICKER=1 \
		claude --plugin-dir $(ROOT)

# Classic layout: no cell beside the prompt, the badge goes in the status line.
test-ux-classic: ux-reset
	@cd $(FIXTURE) && env $(UNSET) \
		OPENAPI_MOD_CONFIG_DIR=$(UX)/config \
		OPENAPI_MOD_STATE_DIR=$(UX)/state \
		CLAUDE_CODE_NO_FLICKER=0 \
		claude --plugin-dir $(ROOT)

# The all-Openapi launcher (bridge on from the start), using the token
# saved by the last test-ux run.
test-cli: $(UX)
	@cd $(FIXTURE) && env $(UNSET) \
		OPENAPI_MOD_CONFIG_DIR=$(UX)/config \
		OPENAPI_MOD_STATE_DIR=$(UX)/state \
		node $(ROOT)/cli/openapi-claude.mjs $(if $(SANDBOX),--sandbox)

clean:
	rm -rf $(UX) $(FIXTURE)/target
