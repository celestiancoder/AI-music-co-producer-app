import pytest
from pytest_socket import SocketBlockedError, SocketConnectBlockedError


@pytest.hookimpl(hookwrapper=True)
def pytest_runtest_makereport(item, call):
    """When pytest-socket blocks a real network call, name the offending test in the report."""
    outcome = yield
    report = outcome.get_result()
    if call.excinfo is not None and isinstance(
        call.excinfo.value, (SocketBlockedError, SocketConnectBlockedError)
    ):
        report.sections.append(
            (
                "Network blocked",
                f"Test {item.nodeid} tried to make a real network request. "
                "Tests must use MockProvider and MockVerifier, never the real Gemini or Supabase.",
            )
        )
