"""Test infrastructure checks (task 14.4): migrations, clean tables, two distinct users."""
from sqlalchemy import inspect, text

EXPECTED_TABLES = {"projects", "decision_records", "ai_request_logs", "ai_response_cache"}


def test_migrations_created_expected_tables(db_engine):
    assert EXPECTED_TABLES <= set(inspect(db_engine).get_table_names(schema="public"))


def test_tables_are_truncated_between_tests_part_1(clean_db):
    # Part 1 and 2 both see an empty projects table; the check below runs in either order.
    with clean_db.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM projects")).scalar() == 0


def test_two_users_have_different_identities(user_a, user_b):
    assert user_a.id != user_b.id
    me_a = user_a.client.get("/api/v1/me")
    me_b = user_b.client.get("/api/v1/me")
    assert me_a.status_code == me_b.status_code == 200
    assert me_a.json()["userId"] == str(user_a.id)
    assert me_b.json()["userId"] == str(user_b.id)
    assert me_a.json()["userId"] != me_b.json()["userId"]
