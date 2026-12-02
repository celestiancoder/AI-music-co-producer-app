import pytest


# Supports Correctness Property 28 (shared vectors), Requirement 9.11.
def test_loads_sample_vectors(load_vectors):
    vectors = load_vectors("sample")
    assert len(vectors) == 2
    for v in vectors:
        assert isinstance(v["name"], str)
        assert "input" in v
        assert isinstance(v["expected"], bool)


def test_missing_vector_file_raises(load_vectors):
    with pytest.raises(FileNotFoundError):
        load_vectors("does-not-exist")
