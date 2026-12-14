# Sourced from project launchers. Only change the current process environment.
project_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
node_release="$(cat "$project_root/.nvmrc")"
node_bin="${NVM_DIR:-$HOME/.nvm}/versions/node/v$node_release/bin"
if [ -x "$node_bin/node" ] && [ "${PATH%%:*}" != "$node_bin" ]; then
  export PATH="$node_bin:$PATH"
fi
node -e 'const [m,n]=process.versions.node.split(".").map(Number); if(m<22||(m===22&&n<18)){console.error("需要 Node.js 22.18 或更高版本，请检查 .nvmrc");process.exit(1)}'
