# pytest report fixtures

Generated offline with pytest 9.2.0, Python 3.14.10 and pluggy 1.6.0 on Linux.
Plugin autoload was disabled. The XML is unedited runner output, so its
timestamps, durations and hostname will vary on regeneration. The project is
copied to a synthetic temporary absolute root. The XML uses relative testcase
file attributes and includes the synthetic absolute path in skip messages.

Run from the repository root with Bash. Set `python_bin` to a local Python 3.14.10
interpreter with pytest 9.2.0 and pluggy 1.6.0 already installed.

```bash
fixtures="$PWD/packages/cli/test/fixtures/reports/pytest"
export PYTEST_DISABLE_PLUGIN_AUTOLOAD=1
timeout 15 "$python_bin" --version
timeout 15 "$python_bin" -m pytest --version
scratch=$(mktemp -d /tmp/invariantly-pytest-report.XXXXXXXX)
cp -R "$fixtures/project/." "$scratch/"
(
  cd "$scratch" || exit 1
  timeout 30 "$python_bin" -m pytest -o junit_family=xunit2 --junitxml="$fixtures/xunit2.xml"
  printf 'xunit2 exit: %s\n' "$?"
  timeout 30 "$python_bin" -m pytest -o junit_family=xunit1 --junitxml="$fixtures/xunit1.xml"
  printf 'xunit1 exit: %s\n' "$?"
  timeout 30 "$python_bin" -m pytest -o junit_family=xunit2 -m integration --junitxml="$fixtures/integration.xml"
  printf 'integration exit: %s\n' "$?"
)
```

| Report | Expected exit | Contents |
| --- | --- | --- |
| `xunit2.xml` | 1 | Nine cases with classname and name, four passed, one failed, two skipped, one xfailed, one setup error. The integration case is deselected. |
| `xunit1.xml` | 1 | The same nine cases with relative `file` and `line` attributes. |
| `integration.xml` | 0 | Only `test_integration` passed. The command-line marker selection overrides the default in `project/pytest.ini`. |

The unit runs include one passing and one skipped parameter case, a method in
`TestGroup` and a method in `TestGroup.TestNested`. Pytest represents xfail
as a skipped case with type `pytest.xfail`.
