import Phaser from "phaser";

export function createGame(
  parent: string,
  scene: Phaser.Types.Scenes.SceneType,
  size: { width: number; height: number } = { width: 960, height: 540 },
  resize = false,
): Phaser.Game {
  return new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: "#070b16",
    scale: {
      mode: resize ? Phaser.Scale.RESIZE : Phaser.Scale.FIT,
      autoCenter: Phaser.Scale.CENTER_BOTH,
      width: resize ? "100%" : size.width,
      height: resize ? "100%" : size.height,
    },
    scene,
    disableContextMenu: true,
    banner: false,
    input: {
      keyboard: false,
      mouse: true,
      touch: true,
    },
  });
}
