import { DesktopPetBuiltinId } from '../../shared/desktopPet/catalog';
import { DesktopPetPlayableAction, DesktopPetState } from '../../shared/desktopPet/constants';
import { DesktopPetMotion } from '../../shared/desktopPet/motionCatalog';
import sleepingPosterUrl from '../assets/desktop-pet/xiaoyuan-sleep.png?url';
import { desktopPetMediaPack, type DesktopPetMediaClip } from './mediaPack';
import { PetVideoPlayer } from './videoPlayer';

interface MediaContext {
  characterId: string;
  state: DesktopPetState;
  visible: boolean;
  reduced: boolean;
  walking: boolean;
  walkId?: number;
  dragging: boolean;
}
const actions = {
  [DesktopPetPlayableAction.Peek]: DesktopPetMotion.Peek,
  [DesktopPetPlayableAction.Nod]: DesktopPetMotion.Nod,
  [DesktopPetPlayableAction.Flutter]: DesktopPetMotion.Flutter,
  [DesktopPetPlayableAction.Happy]: DesktopPetMotion.Happy,
};
const idle = [
  { id: DesktopPetMotion.Idle, weight: 24 },
  { id: DesktopPetMotion.Blink, weight: 4 },
  { id: DesktopPetMotion.LookLeft, weight: 1 },
  { id: DesktopPetMotion.LookRight, weight: 1 },
  { id: DesktopPetMotion.Tilt, weight: 1 },
  { id: DesktopPetMotion.Listen, weight: 1 },
  { id: DesktopPetMotion.Preen, weight: 0.5 },
  { id: DesktopPetMotion.Stretch, weight: 0.5 },
  { id: DesktopPetMotion.Doze, weight: 0.5 },
  { id: DesktopPetMotion.Bow, weight: 0.25 },
  { id: DesktopPetMotion.Hop, weight: 0.1 },
  { id: DesktopPetMotion.Dance, weight: 0.05 },
];
const attention = [
  DesktopPetState.Error,
  DesktopPetState.Waiting,
  DesktopPetState.Thinking,
] as readonly DesktopPetState[];

/** Chooses authored media only; task state remains owned by the main process. */
export class DesktopPetMediaController {
  private context: MediaContext = {
    characterId: '',
    state: DesktopPetState.Idle,
    visible: true,
    reduced: false,
    walking: false,
    dragging: false,
  };
  private pack: DesktopPetMediaClip[] | null = null;
  private transient: DesktopPetMotion | undefined;
  private successor: DesktopPetMotion | undefined;
  private terminalPlayed = false;
  private failed = new Set<DesktopPetMotion>();
  private wanted: DesktopPetMotion | undefined;
  private fallbackAction = false;
  private sleepSettled = false;
  private poster: { url: string; image: HTMLImageElement } | undefined;
  private wantedPosterUrl: string | undefined;
  private posterPending: HTMLImageElement | undefined;
  private releaseVideoOnPoster = false;
  private readonly posterImages: HTMLImageElement[] = [];
  private posterRevision = 0;
  private disposed = false;
  readonly player: PetVideoPlayer;
  constructor(
    private readonly changed: () => void,
    private readonly loadPack = desktopPetMediaPack,
  ) {
    this.player = new PetVideoPlayer({
      changed,
      ended: () => this.ended(),
      started: clip => {
        if (clip.loop || clip.walkId !== undefined || this.sleeping) return;
        this.successor = this.following();
        const next = this.clip(this.successor);
        if (next && !this.failed.has(next.id)) this.player.prepare(next);
      },
      failed: clip => {
        this.failed.add(clip.id);
        if (this.sleeping && clip.id === DesktopPetMotion.Doze) this.holdSleep();
      },
    });
  }

  get supported(): boolean {
    return (
      !this.fallbackAction &&
      (this.sleeping || Boolean(this.pack?.some(clip => clip.id === this.base())))
    );
  }

  private get sleeping(): boolean {
    return (
      this.context.state === DesktopPetState.Sleeping &&
      (this.context.characterId === DesktopPetBuiltinId.Xiaoyuan ||
        Boolean(this.pack?.some(clip => clip.id === DesktopPetMotion.Doze)))
    );
  }

  private sleepPosterUrl(): string | undefined {
    if (this.context.characterId === DesktopPetBuiltinId.Xiaoyuan) return sleepingPosterUrl;
    return this.clip(DesktopPetMotion.Doze)?.posterUrl;
  }

  update(next: Partial<MediaContext>): void {
    if (
      !Object.entries(next).some(
        ([key, value]) => this.context[key as keyof MediaContext] !== value,
      )
    )
      return;
    const characterChanged =
      next.characterId !== undefined && next.characterId !== this.context.characterId;
    const stateChanged = next.state !== undefined && next.state !== this.context.state;
    const previous = this.context;
    const previousBase = this.base();
    const wasSleeping = this.sleeping;
    this.context = { ...this.context, ...next };
    const walkChanged = previous.walkId !== this.context.walkId;
    if (characterChanged) {
      this.pack = this.loadPack(this.context.characterId || DesktopPetBuiltinId.Xiaoyuan);
      this.failed.clear();
      this.clearPoster();
    }
    if (stateChanged || characterChanged) this.terminalPlayed = false;
    if (!this.sleeping) this.sleepSettled = false;
    else if (!this.context.visible || this.context.reduced) this.sleepSettled = true;
    // A pose update can leave the chosen task expression unchanged. Keep its
    // playback phase instead of reloading the same clip on every drag or step.
    if (
      !characterChanged &&
      !stateChanged &&
      !walkChanged &&
      previousBase === this.base() &&
      previous.visible === this.context.visible &&
      previous.reduced === this.context.reduced
    )
      return;
    this.transient =
      wasSleeping &&
      !characterChanged &&
      stateChanged &&
      this.context.state === DesktopPetState.Idle &&
      previous.visible &&
      this.context.visible &&
      !this.context.reduced
        ? DesktopPetMotion.Wake
        : undefined;
    this.successor = undefined;
    this.fallbackAction = false;
    this.wanted = undefined;
    // Attention must replace old celebrations immediately. Ordinary motion
    // changes retain the outgoing frame for the player's decoded-frame handoff.
    if (characterChanged || (stateChanged && attention.includes(this.context.state)))
      this.player.stop();
    this.synchronize(walkChanged);
  }

  private base(terminalPlayed = this.terminalPlayed): DesktopPetMotion {
    const { state, dragging, walking } = this.context;
    if (state === DesktopPetState.Error) return DesktopPetMotion.Concern;
    if (state === DesktopPetState.Waiting) return DesktopPetMotion.Wait;
    if (state === DesktopPetState.Thinking) return DesktopPetMotion.Think;
    if (this.sleeping) return DesktopPetMotion.Doze;
    if (dragging) return DesktopPetMotion.Lift;
    if (walking) return DesktopPetMotion.Walk;
    if (!terminalPlayed && state === DesktopPetState.Completed) return DesktopPetMotion.Happy;
    if (!terminalPlayed && state === DesktopPetState.Greeting) return DesktopPetMotion.Wave;
    return DesktopPetMotion.Idle;
  }

  playAction(action: DesktopPetPlayableAction): boolean {
    const { reduced, visible, dragging, walking, state } = this.context;
    if (reduced || !visible || dragging || walking || this.sleeping || attention.includes(state))
      return true;
    if (!this.pack?.some(clip => clip.id === actions[action])) {
      this.fallbackAction = true;
      this.clearPoster();
      this.player.stop();
      return false;
    }
    this.fallbackAction = false;
    this.transient = actions[action];
    this.failed.delete(this.transient);
    this.synchronize(true);
    return true;
  }

  /** The original pose sequence owns unsupported actions until its real sampled end. */
  finishFallback(sequenceActive: boolean): void {
    if (!this.fallbackAction || sequenceActive) return;
    this.fallbackAction = false;
    this.synchronize();
  }

  private ended(): void {
    if (this.disposed || !this.context.visible || this.context.reduced) return;
    if (this.sleeping && this.wanted === DesktopPetMotion.Doze) {
      this.holdSleep();
      return;
    }
    if (this.wanted === DesktopPetMotion.Walk && this.context.walkId !== undefined) {
      // Keep the last frame until the native window receives the clip's end.
      this.changed();
      return;
    }
    if (this.wanted === DesktopPetMotion.Happy || this.wanted === DesktopPetMotion.Wave)
      this.terminalPlayed = true;
    const next = this.successor ?? this.following();
    this.successor = undefined;
    if (this.wanted === DesktopPetMotion.Doze) this.transient = DesktopPetMotion.Wake;
    else if (this.transient) this.transient = undefined;
    else if (this.base() === DesktopPetMotion.Idle) this.transient = next;
    this.synchronize(true);
  }

  private following(): DesktopPetMotion {
    if (this.wanted === DesktopPetMotion.Doze) return DesktopPetMotion.Wake;
    if (this.transient) return this.base(true);
    if (this.base(true) === DesktopPetMotion.Idle) {
      const candidates = idle.filter(
        clip => !this.failed.has(clip.id) && this.pack?.some(available => available.id === clip.id),
      );
      let pick = Math.random() * candidates.reduce((sum, clip) => sum + clip.weight, 0);
      return (
        candidates.find(clip => {
          pick -= clip.weight;
          return pick <= 0;
        })?.id ?? DesktopPetMotion.Idle
      );
    }
    return this.base(true);
  }

  impact(strength: number): void {
    const { state, visible, reduced, walking, dragging } = this.context;
    if (
      !this.supported ||
      strength < 0.2 ||
      !visible ||
      reduced ||
      walking ||
      dragging ||
      this.sleeping ||
      attention.includes(state) ||
      this.transient === DesktopPetMotion.Land
    )
      return;
    if (!this.pack?.some(clip => clip.id === DesktopPetMotion.Land)) return;
    this.transient = DesktopPetMotion.Land;
    this.synchronize();
  }

  private clearPoster(): void {
    this.posterRevision++;
    for (const image of this.posterImages) image.removeAttribute('src');
    this.poster = this.posterPending = undefined;
    this.wantedPosterUrl = undefined;
    this.releaseVideoOnPoster = false;
  }

  private holdSleep(): void {
    this.sleepSettled = true;
    this.synchronize();
  }

  private loadPoster(url: string, releaseVideo = false): void {
    if (releaseVideo) this.releaseVideoOnPoster = true;
    else if (this.wantedPosterUrl !== url) this.releaseVideoOnPoster = false;
    if (this.wantedPosterUrl === url && this.posterPending) return;
    this.wantedPosterUrl = url;
    if (this.poster?.url === url && !this.posterPending) {
      if (this.releaseVideoOnPoster) {
        this.releaseVideoOnPoster = false;
        this.player.stop();
        this.changed();
      }
      return;
    }
    this.posterPending?.removeAttribute('src');
    const revision = ++this.posterRevision;
    // Keep the decoded poster until its successor is ready, reusing the other
    // slot even when an earlier decode was interrupted. Revisions own completion.
    let image = this.posterImages.find(candidate => candidate !== this.poster?.image);
    if (!image) {
      image = new Image();
      this.posterImages.push(image);
    }
    this.posterPending = image;
    image.src = url;
    void image
      .decode()
      .then(() => {
        if (this.disposed || revision !== this.posterRevision) return;
        this.poster?.image.removeAttribute('src');
        this.poster = { url, image };
        this.posterPending = undefined;
        if (this.releaseVideoOnPoster) {
          this.releaseVideoOnPoster = false;
          this.player.stop();
        }
        this.changed();
      })
      .catch(() => {
        if (revision !== this.posterRevision) return;
        this.posterPending = undefined;
        if (this.releaseVideoOnPoster) {
          this.releaseVideoOnPoster = false;
          this.player.stop();
          this.changed();
        }
      });
  }

  private synchronize(restart = false): void {
    const id = this.transient ?? this.base();
    const clip = this.clip(id);
    if (
      this.context.visible &&
      this.sleeping &&
      (this.sleepSettled || !clip || this.failed.has(id))
    ) {
      this.wanted = id;
      if (this.context.reduced) this.player.stop();
      const sleepPoster = this.sleepPosterUrl();
      if (sleepPoster) {
        // The ended Doze frame remains visible until its identical still is decoded.
        this.loadPoster(sleepPoster, true);
      } else {
        this.player.stop();
        this.clearPoster();
      }
      return;
    }
    if (!this.context.visible || this.context.reduced || this.fallbackAction || !clip) {
      this.wanted = undefined;
      this.player.stop();
      this.clearPoster();
      return;
    }
    this.wanted = id;
    this.loadPoster(clip.posterUrl);
    if (!this.context.reduced && !this.failed.has(id)) {
      this.player.play(clip, restart);
    }
  }

  private clip(id: DesktopPetMotion): DesktopPetMediaClip | undefined {
    const clip = this.pack?.find(clip => clip.id === id);
    if (!clip) return undefined;
    const walkId = this.context.walkId;
    if (id === DesktopPetMotion.Walk && walkId !== undefined)
      return { ...clip, loop: false, walkId };
    // Idle ends once to choose another beat; its successor is decoded in the spare slot.
    return id === DesktopPetMotion.Idle ? { ...clip, loop: false } : clip;
  }

  sample(now: number) {
    const playing = this.player.sample(now);
    const poster = this.poster;
    const sleepPoster = this.sleepPosterUrl();
    return {
      playing,
      poster:
        poster &&
        (poster.url === this.wantedPosterUrl ||
          (this.wanted === DesktopPetMotion.Wake &&
            Boolean(sleepPoster) &&
            poster.url === sleepPoster))
          ? poster.image
          : undefined,
      state: this.player.state,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.player.dispose();
    this.clearPoster();
    this.posterImages.length = 0;
  }
}
