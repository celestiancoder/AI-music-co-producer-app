import pytest

from app.config import Settings
from app.main import create_app
from app.startup_checks import ExposedSecretError, assert_no_exposed_secrets, find_exposed_secrets


def test_vite_service_role_key_is_refused():
    with pytest.raises(ExposedSecretError) as e:
        assert_no_exposed_secrets({"VITE_SUPABASE_SERVICE_ROLE_KEY": "abc"})
    assert "abc" not in str(e.value)


def test_vite_secret_value_is_refused():
    assert find_exposed_secrets({"VITE_X": "sb_secret_123"}) == ["VITE_X"]


def test_publishable_key_and_server_secret_are_fine():
    env = {"VITE_SUPABASE_PUBLISHABLE_KEY": "sb_publishable_1", "SUPABASE_SECRET_KEY": "sb_secret_1"}
    assert find_exposed_secrets(env) == []


def test_create_app_refuses_to_start(monkeypatch):
    monkeypatch.setenv("VITE_SUPABASE_SECRET_KEY", "x")
    with pytest.raises(ExposedSecretError):
        create_app(Settings())


def test_settings_ignore_unused_secret_key(monkeypatch):
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "sb_secret_1")
    monkeypatch.setenv("SUPABASE_SERVICE_ROLE_KEY", "x")
    Settings()
