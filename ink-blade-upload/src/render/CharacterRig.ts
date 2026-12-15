/**
 * CharacterRig — 共用 3D 武侠角色层级骨骼模型（第一阶段占位模型 + 完整关节结构）
 *
 * 严格遵循 GAME_DESIGN.md 2.2 & 2.3 & 9.1：
 * - 两名角色共用同一套骨骼层级，支持移动、转向与后续全部战斗动作扩展
 * - 手持首期武器「长剑」（含剑格、剑柄、轻盈剑穗）
 * - 带有可动衣摆（前/后/左/右四片）与飘动发带，移动时呈现武侠布料动态
 */

import * as THREE from 'three';

export interface CharacterPalette {
  robePrimary: number;
  robeSecondary: number;
  innerTrim: number;
  sashAccent: number;
  skinTone: number;
  hairColor: number;
  bladeColor: number;
  guardColor: number;
}

export const PLAYER_PALETTE: CharacterPalette = {
  robePrimary: 0x1e2226, // 浓墨黑袍
  robeSecondary: 0x2c3238,
  innerTrim: 0xd9d6cd, // 宣纸白里衬
  sashAccent: 0x9c332c, // 低饱和朱砂腰带与发带
  skinTone: 0xd8c7b6,
  hairColor: 0x15171a,
  bladeColor: 0xdce2e6,
  guardColor: 0x6f5e46,
};

export const OPPONENT_PALETTE: CharacterPalette = {
  robePrimary: 0xc8cdc9, // 霜灰素袍
  robeSecondary: 0xaab2b0,
  innerTrim: 0x252a2f, // 墨黑滚边
  sashAccent: 0x3b586e, // 低饱和黛蓝腰带与发带
  skinTone: 0xd5c5b6,
  hairColor: 0x1e2228,
  bladeColor: 0xd8e0e6,
  guardColor: 0x454e56,
};

export interface CharacterJoints {
  root: THREE.Group;
  pelvis: THREE.Group;
  torso: THREE.Group;
  head: THREE.Group;
  hairRibbonUpper: THREE.Group;
  hairRibbonLower: THREE.Group;

  leftShoulder: THREE.Group;
  leftElbow: THREE.Group;
  rightShoulder: THREE.Group;
  rightElbow: THREE.Group;
  weaponMount: THREE.Group;
  swordBaseMarker: THREE.Object3D;
  swordTipMarker: THREE.Object3D;
  swordTassel: THREE.Group;

  leftHip: THREE.Group;
  leftKnee: THREE.Group;
  rightHip: THREE.Group;
  rightKnee: THREE.Group;

  robeFront: THREE.Group;
  robeBack: THREE.Group;
  robeLeft: THREE.Group;
  robeRight: THREE.Group;
}

export class CharacterRig {
  public readonly root: THREE.Group;
  public readonly joints: CharacterJoints;
  private readonly bladeMat: THREE.MeshStandardMaterial;
  private readonly robeMat: THREE.MeshStandardMaterial;
  private readonly disposables: Array<{ dispose: () => void }> = [];

  constructor(palette: CharacterPalette) {
    const root = new THREE.Group();
    this.root = root;

    const robeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.robePrimary,
        roughness: 0.84,
        metalness: 0.04,
      })
    );
    this.robeMat = robeMat;
    const robeSubMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.robeSecondary,
        roughness: 0.86,
        metalness: 0.04,
      })
    );
    const trimMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.innerTrim,
        roughness: 0.8,
      })
    );
    const accentMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.sashAccent,
        roughness: 0.72,
      })
    );
    const skinMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.skinTone,
        roughness: 0.78,
      })
    );
    const hairMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.hairColor,
        roughness: 0.7,
      })
    );
    const bladeMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.bladeColor,
        roughness: 0.25,
        metalness: 0.82,
        emissive: new THREE.Color(0x000000),
        emissiveIntensity: 0,
      })
    );
    this.bladeMat = bladeMat;
    const guardMat = this.track(
      new THREE.MeshStandardMaterial({
        color: palette.guardColor,
        roughness: 0.42,
        metalness: 0.55,
      })
    );

    // 脚底淡墨接触影圆片，增强落地感
    const contactGeo = this.track(new THREE.CircleGeometry(0.46, 24));
    contactGeo.rotateX(-Math.PI / 2);
    const contactMat = this.track(
      new THREE.MeshBasicMaterial({
        color: 0x15181b,
        transparent: true,
        opacity: 0.28,
        depthWrite: false,
      })
    );
    const contactShadow = new THREE.Mesh(contactGeo, contactMat);
    contactShadow.position.y = 0.015;
    root.add(contactShadow);

    // 1. 骨盆节点（站立中心高度约 0.92m）
    const pelvis = new THREE.Group();
    pelvis.position.set(0, 0.92, 0);
    root.add(pelvis);

    const pelvisMesh = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.36, 0.16, 0.24)),
      robeSubMat
    );
    pelvis.add(pelvisMesh);

    // 腰带
    const sashMesh = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.39, 0.11, 0.27)),
      accentMat
    );
    sashMesh.position.y = 0.07;
    pelvis.add(sashMesh);

    // 2. 躯干与领口
    const torso = new THREE.Group();
    torso.position.set(0, 0.1, 0);
    pelvis.add(torso);

    const chestMesh = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.42, 0.48, 0.25)),
      robeMat
    );
    chestMesh.position.y = 0.24;
    torso.add(chestMesh);

    // 武侠交领视觉标识（方便一眼辨认角色正面朝向）
    const lapelLeft = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.08, 0.34, 0.04)),
      trimMat
    );
    lapelLeft.position.set(0.06, 0.31, 0.125);
    lapelLeft.rotation.z = -0.34;
    torso.add(lapelLeft);

    const lapelRight = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.08, 0.34, 0.04)),
      trimMat
    );
    lapelRight.position.set(-0.06, 0.31, 0.125);
    lapelRight.rotation.z = 0.34;
    torso.add(lapelRight);

    // 护肩披肩块，增强国风武者轮廓
    const shoulderPadGeo = this.track(new THREE.BoxGeometry(0.18, 0.08, 0.26));
    const padL = this.makeMesh(shoulderPadGeo, robeSubMat);
    padL.position.set(0.24, 0.45, 0);
    padL.rotation.z = -0.18;
    torso.add(padL);

    const padR = this.makeMesh(shoulderPadGeo, robeSubMat);
    padR.position.set(-0.24, 0.45, 0);
    padR.rotation.z = 0.18;
    torso.add(padR);

    // 3. 头部、发髻与可动发带
    const head = new THREE.Group();
    head.position.set(0, 0.54, 0);
    torso.add(head);

    const neckMesh = this.makeMesh(
      this.track(new THREE.CylinderGeometry(0.065, 0.075, 0.1, 8)),
      skinMat
    );
    neckMesh.position.y = 0.02;
    head.add(neckMesh);

    const headMesh = this.makeMesh(
      this.track(new THREE.SphereGeometry(0.135, 14, 12)),
      skinMat
    );
    headMesh.position.y = 0.16;
    headMesh.scale.set(0.92, 1.06, 0.96);
    head.add(headMesh);

    // 头发冠盖与发髻
    const hairCap = this.makeMesh(
      this.track(new THREE.SphereGeometry(0.142, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.62)),
      hairMat
    );
    hairCap.position.set(0, 0.18, -0.012);
    head.add(hairCap);

    const topknot = this.makeMesh(
      this.track(new THREE.CylinderGeometry(0.048, 0.056, 0.09, 10)),
      hairMat
    );
    topknot.position.set(0, 0.33, -0.03);
    head.add(topknot);

    const hairBand = this.makeMesh(
      this.track(new THREE.TorusGeometry(0.055, 0.013, 6, 12)),
      accentMat
    );
    hairBand.rotation.x = Math.PI / 2;
    hairBand.position.set(0, 0.305, -0.03);
    head.add(hairBand);

    // 两段式动态发带（向后飘动）
    const hairRibbonUpper = new THREE.Group();
    hairRibbonUpper.position.set(0, 0.29, -0.085);
    head.add(hairRibbonUpper);

    const ribbonMesh1 = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.055, 0.26, 0.015)),
      accentMat
    );
    ribbonMesh1.position.set(0, -0.13, 0);
    hairRibbonUpper.add(ribbonMesh1);

    const hairRibbonLower = new THREE.Group();
    hairRibbonLower.position.set(0, -0.25, 0);
    hairRibbonUpper.add(hairRibbonLower);

    const ribbonMesh2 = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.042, 0.24, 0.012)),
      accentMat
    );
    ribbonMesh2.position.set(0, -0.12, 0);
    hairRibbonLower.add(ribbonMesh2);

    // 4. 双臂（左臂 +X，右臂 -X，符合角色面向 +Z 约定）
    const createArm = (side: 1 | -1) => {
      const shoulder = new THREE.Group();
      shoulder.position.set(side * 0.26, 0.42, 0);
      torso.add(shoulder);

      const upperArm = this.makeMesh(
        this.track(new THREE.BoxGeometry(0.125, 0.3, 0.135)),
        robeMat
      );
      upperArm.position.y = -0.14;
      shoulder.add(upperArm);

      const elbow = new THREE.Group();
      elbow.position.set(0, -0.29, 0);
      shoulder.add(elbow);

      // 束袖小臂
      const forearm = this.makeMesh(
        this.track(new THREE.CylinderGeometry(0.058, 0.048, 0.28, 8)),
        robeSubMat
      );
      forearm.position.y = -0.13;
      elbow.add(forearm);

      const wristWrap = this.makeMesh(
        this.track(new THREE.CylinderGeometry(0.052, 0.05, 0.075, 8)),
        trimMat
      );
      wristWrap.position.y = -0.24;
      elbow.add(wristWrap);

      const hand = this.makeMesh(
        this.track(new THREE.SphereGeometry(0.046, 8, 8)),
        skinMat
      );
      hand.position.y = -0.3;
      elbow.add(hand);

      return { shoulder, elbow };
    };

    const leftArm = createArm(1);
    const rightArm = createArm(-1);

    // 5. 右手长剑（首期武器：长剑）
    const weaponMount = new THREE.Group();
    weaponMount.position.set(0, -0.3, 0.02);
    rightArm.elbow.add(weaponMount);

    // 剑柄
    const hilt = this.makeMesh(
      this.track(new THREE.CylinderGeometry(0.018, 0.021, 0.24, 8)),
      hairMat
    );
    hilt.rotation.x = Math.PI / 2;
    hilt.position.set(0, 0, -0.05);
    weaponMount.add(hilt);

    // 剑格（护手）
    const guard = this.makeMesh(
      this.track(new THREE.BoxGeometry(0.15, 0.032, 0.045)),
      guardMat
    );
    guard.position.set(0, 0, 0.08);
    weaponMount.add(guard);

    // 剑身（修长中式直剑，全长约 1.05m，轮廓清晰）
    const bladeGeo = this.track(new THREE.BoxGeometry(0.046, 0.012, 0.96));
    const blade = this.makeMesh(bladeGeo, bladeMat);
    blade.position.set(0, 0, 0.56);
    weaponMount.add(blade);

    const tipGeo = this.track(new THREE.ConeGeometry(0.026, 0.14, 4));
    tipGeo.rotateX(Math.PI / 2);
    tipGeo.scale(1.25, 0.32, 1.0);
    const tip = this.makeMesh(tipGeo, bladeMat);
    tip.position.set(0, 0, 1.11);
    weaponMount.add(tip);

    // 剑根与剑尖实时锚点，供水墨刀光拖尾追踪真实 3D 剑锋轨迹
    const swordBaseMarker = new THREE.Object3D();
    swordBaseMarker.position.set(0, 0, 0.14);
    weaponMount.add(swordBaseMarker);

    const swordTipMarker = new THREE.Object3D();
    swordTipMarker.position.set(0, 0, 1.18);
    weaponMount.add(swordTipMarker);

    // 剑穗（尾端可摆动装饰）
    const swordTassel = new THREE.Group();
    swordTassel.position.set(0, 0, -0.18);
    weaponMount.add(swordTassel);

    const tasselMesh = this.makeMesh(
      this.track(new THREE.CylinderGeometry(0.01, 0.022, 0.22, 6)),
      accentMat
    );
    tasselMesh.position.set(0, -0.11, 0);
    swordTassel.add(tasselMesh);

    // 6. 四片动态衣摆（挂接在骨盆下沿）
    const createRobePanel = (
      x: number,
      z: number,
      width: number,
      height: number,
      depth: number,
      mat: THREE.Material
    ) => {
      const panelGroup = new THREE.Group();
      panelGroup.position.set(x, -0.03, z);
      pelvis.add(panelGroup);

      const panelMesh = this.makeMesh(
        this.track(new THREE.BoxGeometry(width, height, depth)),
        mat
      );
      panelMesh.position.y = -height * 0.5;
      panelGroup.add(panelMesh);
      return panelGroup;
    };

    const robeFront = createRobePanel(0, 0.13, 0.26, 0.56, 0.025, robeMat);
    const robeBack = createRobePanel(0, -0.135, 0.34, 0.64, 0.028, robeMat);
    const robeLeft = createRobePanel(0.185, 0, 0.028, 0.54, 0.24, robeSubMat);
    const robeRight = createRobePanel(-0.185, 0, 0.028, 0.54, 0.24, robeSubMat);

    // 7. 双腿（左腿 +X，右腿 -X）
    const createLeg = (side: 1 | -1) => {
      const hip = new THREE.Group();
      hip.position.set(side * 0.115, -0.06, 0);
      pelvis.add(hip);

      const thigh = this.makeMesh(
        this.track(new THREE.CylinderGeometry(0.082, 0.068, 0.42, 8)),
        robeSubMat
      );
      thigh.position.y = -0.21;
      hip.add(thigh);

      const knee = new THREE.Group();
      knee.position.set(0, -0.42, 0);
      hip.add(knee);

      const shin = this.makeMesh(
        this.track(new THREE.CylinderGeometry(0.062, 0.048, 0.41, 8)),
        hairMat
      );
      shin.position.y = -0.2;
      knee.add(shin);

      const boot = this.makeMesh(
        this.track(new THREE.BoxGeometry(0.1, 0.09, 0.22)),
        hairMat
      );
      boot.position.set(0, -0.41, 0.045);
      knee.add(boot);

      return { hip, knee };
    };

    const leftLeg = createLeg(1);
    const rightLeg = createLeg(-1);

    this.joints = {
      root,
      pelvis,
      torso,
      head,
      hairRibbonUpper,
      hairRibbonLower,
      leftShoulder: leftArm.shoulder,
      leftElbow: leftArm.elbow,
      rightShoulder: rightArm.shoulder,
      rightElbow: rightArm.elbow,
      weaponMount,
      swordBaseMarker,
      swordTipMarker,
      swordTassel,
      leftHip: leftLeg.hip,
      leftKnee: leftLeg.knee,
      rightHip: rightLeg.hip,
      rightKnee: rightLeg.knee,
      robeFront,
      robeBack,
      robeLeft,
      robeRight,
    };
  }

  /**
   * 实时驱动剑身光泽（蓝霸体苍蓝剑辉 / 红振刀朱红锋芒 / 普攻淡白剑意）与受击瞬闪反馈
   */
  setVisualFeedback(params: {
    bladeEmissiveHex: number;
    bladeEmissiveIntensity: number;
    bodyFlashHex: number;
    bodyFlashIntensity: number;
  }): void {
    this.bladeMat.emissive.setHex(params.bladeEmissiveHex);
    this.bladeMat.emissiveIntensity = params.bladeEmissiveIntensity;
    this.robeMat.emissive.setHex(params.bodyFlashHex);
    this.robeMat.emissiveIntensity = params.bodyFlashIntensity;
  }

  getSwordWorldSegment(outBase: THREE.Vector3, outTip: THREE.Vector3): void {
    this.root.updateMatrixWorld(true);
    this.joints.swordBaseMarker.getWorldPosition(outBase);
    this.joints.swordTipMarker.getWorldPosition(outTip);
  }

  private track<T extends { dispose: () => void }>(resource: T): T {
    this.disposables.push(resource);
    return resource;
  }

  private makeMesh(geometry: THREE.BufferGeometry, material: THREE.Material): THREE.Mesh {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  dispose(): void {
    for (const resource of this.disposables) {
      resource.dispose();
    }
    this.disposables.length = 0;
  }
}
