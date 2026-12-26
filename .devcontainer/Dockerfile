FROM node:25.9.0-bookworm

# Build arguments for versions
ARG TZ=UTC
ARG CLAUDE_CODE_VERSION=latest
ARG GIT_DELTA_VERSION=0.18.2

# Set timezone
ENV TZ=${TZ}
RUN ln -snf /usr/share/zoneinfo/$TZ /etc/localtime && echo $TZ > /etc/timezone

# Install additional tools
RUN apt-get update && export DEBIAN_FRONTEND=noninteractive \
    && apt-get -y install --no-install-recommends \
    git \
    postgresql-client \
    curl \
    vim \
    nano \
    fzf \
    jq \
    sudo \
    gnupg2 \
    dnsutils \
    ca-certificates \
    && apt-get clean -y && rm -rf /var/lib/apt/lists/*

# Install GitHub CLI
RUN curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | dd of=/usr/share/keyrings/githubcli-archive-keyring.gpg \
    && chmod go+r /usr/share/keyrings/githubcli-archive-keyring.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | tee /etc/apt/sources.list.d/github-cli.list > /dev/null \
    && apt-get update \
    && apt-get install -y gh \
    && apt-get clean -y && rm -rf /var/lib/apt/lists/*

    # Install Deno, to run the Fluxbase resource tests (deno test). Bundling no
    # longer needs it: the CLI bundles on its own since 2026.12.8.
RUN ARCH=$(dpkg --print-architecture) \
    && if [ "$ARCH" = "amd64" ]; then DENO_ARCH="x86_64-unknown-linux-gnu"; \
    elif [ "$ARCH" = "arm64" ]; then DENO_ARCH="aarch64-unknown-linux-gnu"; \
    else echo "Unsupported architecture: $ARCH" && exit 1; fi \
    && DENO_VERSION=$(curl -s https://api.github.com/repos/denoland/deno/releases/latest | grep '"tag_name"' | sed -E 's/.*"v([^"]+)".*/\1/') \
    && curl -fsSL "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/deno-${DENO_ARCH}.zip" -o /tmp/deno.zip \
    && unzip -q /tmp/deno.zip -d /usr/local/bin \
    && chmod +x /usr/local/bin/deno \
    && rm /tmp/deno.zip \
    && deno --version

# Set up non-root user
ARG USERNAME=node
ARG USER_UID=1000
ARG USER_GID=$USER_UID

# Install Bun. The installer puts it in $BUN_INSTALL (default: $HOME/.bun) and
# this RUN executes as root, so point it at the dev user's home, where PATH
# and post-create.sh look for it. Installed to /root it is unreachable for the
# node user, and post-create.sh downloads it again on every container create.
# The variable goes on the installer (bash), not on curl.
RUN curl -fsSL https://bun.sh/install | BUN_INSTALL=/home/$USERNAME/.bun bash \
    && chown -R $USERNAME:$USERNAME /home/$USERNAME/.bun
ENV PATH=/home/$USERNAME/.bun/bin:$PATH

# Install Fluxbase CLI for resource synchronization
ARG FLUXBASE_CLI_VERSION=v2026.12.8
RUN curl -fsSL https://raw.githubusercontent.com/nimbleflux/fluxbase/main/install-cli.sh | bash -s -- ${FLUXBASE_CLI_VERSION:-latest}

# Configure git to trust the workspace directory
RUN git config --system --add safe.directory /workspace

# Configure default editor and shell
ENV EDITOR=nano

# Install Claude Code globally
RUN npm install -g @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}

# Create Claude config directory
RUN mkdir -p /home/$USERNAME/.claude && chown -R $USERNAME:$USERNAME /home/$USERNAME/.claude

# Set up npm global directory
RUN mkdir -p /usr/local/share/npm-global \
    && chown -R $USERNAME:$USERNAME /usr/local/share/npm-global \
    && npm config set prefix /usr/local/share/npm-global

# Add npm global bin to PATH
ENV PATH=/usr/local/share/npm-global/bin:$PATH

# Allow node user to run firewall script with sudo
RUN echo "$USERNAME ALL=(ALL) NOPASSWD: /usr/local/bin/init-firewall.sh" >> /etc/sudoers

USER $USERNAME

# Automatically unset NODE_OPTIONS to avoid VS Code debugger conflicts
RUN echo 'unset NODE_OPTIONS' >> ~/.bashrc

# Set DEVCONTAINER environment variable
ENV DEVCONTAINER=true

WORKDIR /workspace

# Override the node image's entrypoint to work with devcontainers
ENTRYPOINT []
CMD ["/bin/bash"]
