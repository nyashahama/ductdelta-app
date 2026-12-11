set working-directory := ".."

# Run the local disposable load fixture.
loadtest profile="smoke" mode="run":
    ./loadtest/run.sh {{profile}} {{mode}}
