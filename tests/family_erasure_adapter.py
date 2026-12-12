"""Exercise the private worker interface inside the existing disposable psql fixture.

Run this test on a fresh development stack through 037, 045 and 046 before
the full closure workflow is available. It prints rollback-only SQL. Its
fictional functions cannot replace an installation of the actual worker.
"""

from pathlib import Path
import sys
from tempfile import TemporaryDirectory

root = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(root / "scripts"))
import family_erasure_adapter as adapter


def generate_fixture():
    tests = root / "tests"
    standins = (tests / "fixtures/family_contract_standins.sql.txt").read_text()
    checks = (tests / "fixtures/family_contract_assertions.sql.txt").read_text()
    helpers = adapter.checked_file(
        root / "migrations/045_accepted_family_invitation_history.sql", adapter.HELPER_SHA
    )
    with TemporaryDirectory() as location:
        sandbox = Path(location) / "source"
        (sandbox / "migrations").mkdir(parents=True)
        (sandbox / "migrations/044_account_erasure.sql").write_text(standins)
        try:
            adapter.generate(sandbox, sandbox.parent / "review.sql")
        except ValueError as error:
            assert "SHA-256 mismatch" in str(error)
        else:
            raise AssertionError("The generator accepted a fictional worker as a release input.")

    invitation = (tests / "family_hub.sql").read_text()
    accept = "select public.accept_invite('fa300000-0000-4000-a000-000000000001');"
    setup, separator, _ = invitation.partition(accept)
    assert separator and "begin;" in setup and "commit;" not in setup
    sql = adapter._guard_and_replacements(standins, helpers)
    assert sql.startswith("begin;\n") and sql.endswith("commit;\n")
    yield setup + accept
    yield "reset role;"
    yield "set local mushavo.contract_fixture='local-045';"
    yield "select set_config('mushavo.fixture_mac', gen_random_uuid()::text, true) is not null;"
    yield standins
    yield """do $$ begin
      assert mushavo_internal.erasure_inventory('fa100000-0000-4000-a000-000000000002')
          ->'blockers'='["shared_contact_history"]'::jsonb;
    end $$;"""
    yield sql.removeprefix("begin;\n").removesuffix("commit;\n")
    yield checks
    yield "rollback;"


if __name__ == "__main__":
    print("\n".join(generate_fixture()))
