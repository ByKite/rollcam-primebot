import pytest

from benchmarks.faults import inject


@pytest.mark.parametrize("n", range(1, 16), ids=[f"F{i:02d}" for i in range(1, 16)])
def test_injection(n):
    result = inject(n)
    assert result["passed"], result
