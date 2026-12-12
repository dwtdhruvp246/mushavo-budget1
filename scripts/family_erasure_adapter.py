"""Create a separate SQL review file from the exact approved inputs. Never run SQL here."""

import argparse
from hashlib import sha256
from pathlib import Path
import re


BASE_SHA = "96c3c75381e4bada6a4e3e6e8003f0783c75a80718ef92d96fdf9c8def88081d"
HELPER_SHA = "8c0d21d9599c4a95a0cf7131e086ddfcdc6ed831cd0ed5a0c0b53ad5d6edd151"
FLAGS = re.IGNORECASE | re.DOTALL | re.MULTILINE
KEY = "accepted_family_invitations"
PLAN = "mushavo_internal.family_invitation_erasure_plan"
CHECK = "mushavo_internal.check_detached_family_invitations"
DETACH = "mushavo_internal.detach_accepted_family_invitations"


def checked_file(path, expected):
    contents = path.read_bytes()
    if sha256(contents).hexdigest() != expected:
        raise ValueError(f"Input SHA-256 mismatch for {path.name}. Stop and reconcile the candidate.")
    return contents.decode("utf-8")


def unique(pattern, source, label):
    found = list(re.finditer(pattern, source, FLAGS))
    if len(found) != 1:
        raise ValueError(f"Expected one {label}, found {len(found)}. Stop for source review.")
    return found[0]


def definition(source, signature):
    name = re.escape(signature.split("(")[0])
    return unique(
        rf"^create\s+(?:or\s+replace\s+)?function\s+"
        rf"(?P<header>{name}\s*\([^;]{{1,900}}?\)\s+returns\s+[^;]{{1,400}}?\bas\s+)"
        r"(?P<tag>\$[a-z_0-9]*\$)(?P<body>.*?)(?P=tag)\s*;",
        source, signature,
    )


def inventory(body):
    # Filter the invite relation in the original contact check, retaining the
    # rest of that predicate, former-member checks and all independent holds.
    invite = unique(r"\bfrom\s+public\.invites\s+(?:as\s+)?(?P<alias>[a-z_]\w*)\b",
                    body, "invitation relation in the contact classification")
    alias = invite["alias"]
    contact = unique(r"'shared_contact_history'", body, "shared-contact guard")
    if alias.lower() in {"where", "join", "left", "right", "on", "inner", "full"}:
        raise ValueError("Unrecognised invitation alias.")
    attribution = body[invite.end():contact.start()]
    if ";" in attribution or "recipient_id" not in attribution:
        raise ValueError("Unrecognised identity classification for invitation history.")
    filtered = f"""from (
        select candidate.* from public.invites candidate
        where not exists (
          select from jsonb_to_recordset({PLAN}(subject)->'accepted') as eligible(id uuid)
          where eligible.id=candidate.id)
      ) {alias}"""
    return body[:invite.start()] + filtered + body[invite.end():]


def intent(body):
    # Preserve the exact JSON structure and MAC for previously eligible cases.
    # Bind only the approved history fields, with no email in the journal.
    original = body.strip().removesuffix(";")
    if not re.match(r"(?:with|select)\s", original, FLAGS) or "'subject_id'" not in original:
        raise ValueError("Unrecognised signed decision query.")
    return f"""
  select original.receipt ||
    case when contacts.accepted='[]'::jsonb then '{{}}'::jsonb
      else jsonb_build_object('{KEY}',contacts.accepted) end
  from (
{original}
  ) as original(receipt)
  cross join lateral (
    select {PLAN}((original.receipt->>'subject_id')::uuid)->'accepted' as accepted
  ) as contacts
"""


def prepare(body):
    # Only the original signed prepare may reach this transition. Raising in
    # the helper rolls back the entire original transaction, including stage.
    change = unique(r"\bupdate\s+mushavo_internal\.account_erasure_jobs\s+set\s+"
                    r"stage\s*=\s*'external_pending'[^;]*;", body, "committed preparation transition")
    before = body[:change.start()]
    if not re.search(r"proof\s+is\s+distinct\s+from\s+mushavo_internal\.erasure_mac\(plan\)", before, FLAGS):
        raise ValueError("Original signed preparation check unavailable.")
    if not re.search(r"\bintent\s*=\s*plan\b", change[0], FLAGS):
        raise ValueError("Signed preparation does not retain the expected plan.")
    extra = f"""
  perform {DETACH}(subject,coalesce(plan->'{KEY}','[]'::jsonb));"""
    return body[:change.end()] + extra + body[change.end():]


def finish(body):
    change = unique(r"\bupdate\s+mushavo_internal\.account_erasure_jobs\s+set\s+"
                    r"stage\s*=\s*'complete'[^;]*;", body, "final completion transition")
    if not re.search(r"j\.stage\s*<>\s*'external_pending'", body[:change.start()], FLAGS):
        raise ValueError("Finalization did not require a prepared case.")
    extra = f"""lock table public.workspaces,public.invites in share row exclusive mode nowait;
    perform {CHECK}(j.subject_id,coalesce(j.intent->'{KEY}','[]'::jsonb));
    """
    return body[:change.start()] + extra + body[change.start():]


def restore(body):
    branch = unique(r"if\s+j\.stage\s+in\s*\(\s*'external_pending'\s*,\s*'complete'\s*\)\s+then",
                    body, "existing execution check")
    if not re.search(r"p_proof\s+is\s+distinct\s+from\s+mushavo_internal\.erasure_mac\(p_intent\)",
                     body[:branch.start()], FLAGS):
        raise ValueError("The original replay authentication was not found.")
    # This read-only comparison runs only after the original receipt MAC and
    # input identity are checked. The 044 checks on job and residue still run.
    extra = f"""
    lock table public.workspaces,public.invites in share row exclusive mode nowait;
    perform {CHECK}(p_subject,coalesce(p_intent->'{KEY}','[]'::jsonb),
      j.stage='complete');"""
    return body[:branch.end()] + extra + body[branch.end():]


CHANGES = {
    "mushavo_internal.erasure_inventory(uuid,jsonb)": inventory,
    "mushavo_internal.erasure_intent(uuid)": intent,
    "mushavo_internal.erasure_prepare(uuid,text)": prepare,
    "public.account_erasure_step(uuid,text,text)": finish,
    "public.account_erasure_restore(uuid,uuid,text,timestamptz,jsonb,text)": restore,
}
HELPERS = [f"{PLAN}(uuid)", f"{DETACH}(uuid,jsonb)", f"{CHECK}(uuid,jsonb,boolean)"]


def _guard_and_replacements(source, helpers):
    guards = []
    replacements = []
    for signature in [*CHANGES, *HELPERS]:
        original = definition(helpers if signature in HELPERS else source, signature)
        body = original["body"]
        digest = sha256(body.encode("utf-8")).hexdigest()
        guards.append(f"""  if not exists (
    select from pg_catalog.pg_proc p where p.oid=pg_catalog.to_regprocedure('{signature}')
      and encode(sha256(convert_to(p.prosrc,'UTF8')),'hex')='{digest}'
  ) then raise exception 'Missing or changed routine {signature}'; end if;""")
        if signature in CHANGES:
            new_body = CHANGES[signature](body)
            tag = original["tag"]
            replacements.append(f"create or replace function {original['header']}{tag}{new_body}{tag};")
    return "\n".join(["begin;", "do $verify$", "begin", *guards, "end $verify$;",
                      "", "\n\n".join(replacements), "", "commit;", ""])


def generate(checkout, output):
    directory = checkout.resolve() / "migrations"
    source = checked_file(directory / "044_account_erasure.sql", BASE_SHA)
    helpers = checked_file(directory / "045_accepted_family_invitation_history.sql", HELPER_SHA)
    if output.resolve().is_relative_to(checkout.resolve()):
        raise ValueError("Select a separate review path outside the application checkout.")
    contents = _guard_and_replacements(source, helpers)
    with output.open("x", encoding="utf-8") as target:
        target.write(f"-- Private review only. Source 044 SHA-256 {BASE_SHA}\n")
        target.write(f"-- Source 045 SHA-256 {HELPER_SHA}\n")
        target.write(contents)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    try:
        generate(args.checkout, args.output)
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print("Wrote the guarded SQL for isolated review. No database was opened.")
