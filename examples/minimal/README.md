# Minimal: your pi, in a box

No config needed. In any folder:

```sh
pibox            # pi's TUI, in the box
pibox -p "explain this repo"
pibox shell      # bash in the box; type `pi` there
pibox up         # keep a box up; then `pibox attach` in other terminals
pibox print      # what the box sees, and where each key comes from
```

What you get by default:
- this folder read-write, at its own path
- your pi's skills, extensions, settings and default model; its keys stay on the Mac
- sessions next to your normal pi sessions for this folder, so `pi --resume` on the Mac sees them
- no internet: a blocked request tells you to run `pibox allow <host>`

The optional [pibox.yaml](pibox.yaml) here adds the usual package registries, so `npm install` and `pip install` work.
It also points at [Dockerfile](Dockerfile): the smallest one pibox accepts, the base image as is, as a starting
point for your own tools.
