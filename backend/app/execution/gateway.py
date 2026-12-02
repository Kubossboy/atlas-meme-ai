from app.safety import LiveTradingDisabled


class PaperExecutionGateway:
    """The only execution entry point.

    It records that the process is paper-only. It has no transaction builder,
    no signer, and no RPC submission method.
    """

    mode = "paper"

    def status(self) -> dict:
        return {
            "mode": self.mode,
            "live_submission": "disabled",
            "signing": "disabled",
            "paper_ledger": "active",
            "detail": (
                "Paper ledger is active. Fills are simulated from stored observations. "
                "Live order submission and transaction signing are forbidden."
            ),
        }

    def submit_order(self, *_args: object, **_kwargs: object) -> None:
        raise LiveTradingDisabled(
            "Live order submission is forbidden. ATLAS MEME AI is paper-only "
            "and has no signing or submission path."
        )


gateway = PaperExecutionGateway()
