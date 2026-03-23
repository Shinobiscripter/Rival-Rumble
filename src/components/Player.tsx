/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
*/

import { useRef, useEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import { RigidBody, RapierRigidBody, useRapier, CapsuleCollider } from '@react-three/rapier';
import { PointerLockControls, Line } from '@react-three/drei';
import * as THREE from 'three';
import { useGameStore } from '../store';

const SPEED = 12;
const MAX_LASER_DIST = 100;

export function Player() {
  const body = useRef<RapierRigidBody>(null);
  const { camera } = useThree();
  const { rapier, world } = useRapier();
  
  const playerState = useGameStore(state => state.playerState);
  const gameState = useGameStore(state => state.gameState);
  const addLaser = useGameStore(state => state.addLaser);
  const hitEnemy = useGameStore(state => state.hitEnemy);
  const addParticles = useGameStore(state => state.addParticles);

  const keys = useRef({ 
    w: false, a: false, s: false, d: false,
    arrowup: false, arrowdown: false, arrowleft: false, arrowright: false,
    e: false, q: false, shift: false, control: false, ' ': false
  });
  const lastEmitTime = useRef(0);
  const lastShootTime = useRef(0);
  const grapplePoint = useRef<THREE.Vector3 | null>(null);
  const grappleTarget = useRef<THREE.Vector3 | null>(null);
  const isShielding = useRef(false);
  const isSprinting = useRef(false);
  const isSliding = useRef(false);
  const slideTime = useRef(0);
  const isWallRunning = useRef(false);
  const wallSide = useRef<'left' | 'right' | null>(null);

  const gunGroupRef = useRef<THREE.Group>(null);
  const gunVisualRef = useRef<THREE.Group>(null);
  const gunBarrelRef = useRef<THREE.Group>(null);
  const grappleLineRef = useRef<THREE.Line>(null);
  const predictionLineRef = useRef<THREE.Line>(null);

  const shieldStamina = useGameStore(state => state.shieldStamina);

  const grappleLine = useMemo(() => {
    const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const material = new THREE.LineBasicMaterial({ color: '#ff00ff', linewidth: 2 });
    return new THREE.Line(geometry, material);
  }, []);

  const predictionLine = useMemo(() => {
    const geometry = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
    const material = new THREE.LineBasicMaterial({ color: '#00ffff', transparent: true, opacity: 0.3, linewidth: 1 });
    return new THREE.Line(geometry, material);
  }, []);

  // More robust mobile detection (checks for touch support)
  const isTouchDevice = useRef(false);
  useEffect(() => {
    isTouchDevice.current = window.matchMedia('(pointer: coarse)').matches || 
                           'ontouchstart' in window || 
                           navigator.maxTouchPoints > 0;
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key in keys.current) {
        keys.current[key as keyof typeof keys.current] = true;
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (key in keys.current) {
        keys.current[key as keyof typeof keys.current] = false;
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
    };
  }, []);

  const updatePlayerPosition = useGameStore(state => state.updatePlayerPosition);

  // Grapple logic
  const startGrapple = () => {
    if (gameState !== 'playing' || playerState !== 'active' || grapplePoint.current) return;
    
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
    const rayStart = camera.position.clone().add(raycaster.ray.direction.clone().multiplyScalar(0.8));
    const ray = new rapier.Ray(rayStart, raycaster.ray.direction);
    const hit = world.castRay(ray, 50, true);

    if (hit) {
      const hitPoint = ray.pointAt(hit.timeOfImpact);
      grapplePoint.current = new THREE.Vector3(hitPoint.x, hitPoint.y, hitPoint.z);
    }
  };

  const stopGrapple = () => {
    grapplePoint.current = null;
  };

  // Shooting logic function
  const shoot = () => {
    if (gameState !== 'playing' || playerState !== 'active' || isShielding.current) return;
    
    // Rate limit shooting
    const now = Date.now();
    if (now - lastShootTime.current < 200) return;
    lastShootTime.current = now;

    // Raycast from camera
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);

    // Start raycast slightly ahead of the camera to avoid hitting the player's own collider
    const rayStart = camera.position.clone().add(raycaster.ray.direction.clone().multiplyScalar(0.8));
    const ray = new rapier.Ray(rayStart, raycaster.ray.direction);
    const hit = world.castRay(ray, MAX_LASER_DIST, true);

    const startPosVec = new THREE.Vector3();
    if (gunBarrelRef.current) {
      gunBarrelRef.current.getWorldPosition(startPosVec);
    } else {
      startPosVec.copy(camera.position);
    }
    const startPos: [number, number, number] = [startPosVec.x, startPosVec.y, startPosVec.z];

    // Apply recoil
    if (gunVisualRef.current) {
      gunVisualRef.current.position.z = -0.4;
      gunVisualRef.current.rotation.x = 0.1;
    }

    let endPos: [number, number, number];

    if (hit) {
      const hitPoint = ray.pointAt(hit.timeOfImpact);
      endPos = [hitPoint.x, hitPoint.y, hitPoint.z];
      
      const collider = hit.collider;
      const rb = collider.parent();
      if (rb && rb.userData) {
        const userData = rb.userData as { name?: string };
        const name = userData.name;
        
        if (name) {
          // Check if it's a bot
          if (name.startsWith('bot-')) {
            hitEnemy(name, true);
          } 
          // Check if it's another player (socket ID)
          else if (name !== 'player' && useGameStore.getState().otherPlayers[name]) {
            hitEnemy(name, true);
          }
        }
      }
      
      addParticles(endPos, '#00ffff');
    } else {
      endPos = [
        camera.position.x + raycaster.ray.direction.x * MAX_LASER_DIST,
        camera.position.y + raycaster.ray.direction.y * MAX_LASER_DIST,
        camera.position.z + raycaster.ray.direction.z * MAX_LASER_DIST
      ];
    }

    addLaser(startPos, endPos, '#00ffff');
  };

  useFrame((state, delta) => {
    if (!body.current || gameState !== 'playing') return;

    const mobileInput = useGameStore.getState().mobileInput;
    const k = keys.current;

    // Handle Actions
    if (mobileInput.shooting) shoot();
    if (mobileInput.grappling) startGrapple(); else if (!k.e) stopGrapple();
    
    // Shield logic with stamina
    isShielding.current = (k.q || mobileInput.shielding) && shieldStamina > 0;
    if (useGameStore.getState().isShielding !== isShielding.current) {
      useGameStore.setState({ isShielding: isShielding.current });
    }
    if (k.e) startGrapple(); else if (!mobileInput.grappling) stopGrapple();

    // Movement
    const velocity = body.current.linvel();
    const pos = body.current.translation();
    
    // Check if grounded
    const ray = new rapier.Ray({ x: pos.x, y: pos.y, z: pos.z }, { x: 0, y: -1, z: 0 });
    const groundHit = world.castRay(ray, 1.2, true);
    const isGrounded = !!groundHit;

    // Sprinting
    isSprinting.current = k.shift && isGrounded && !isShielding.current;
    let currentSpeed = SPEED;
    if (isSprinting.current) currentSpeed *= 1.6;

    // Sliding
    if (k.control && isGrounded && !isSliding.current && velocity.x**2 + velocity.z**2 > 10) {
      isSliding.current = true;
      slideTime.current = 0.8;
    }
    if (isSliding.current) {
      slideTime.current -= delta;
      currentSpeed *= 1.5;
      if (slideTime.current <= 0 || !k.control) isSliding.current = false;
    }

    // Wall Running
    isWallRunning.current = false;
    wallSide.current = null;
    if (!isGrounded) {
      const forward = new THREE.Vector3();
      camera.getWorldDirection(forward);
      forward.y = 0;
      forward.normalize();
      const right = new THREE.Vector3().crossVectors(forward, camera.up).normalize();

      // Raycast left and right
      const rayL = new rapier.Ray(pos, { x: -right.x, y: 0, z: -right.z });
      const rayR = new rapier.Ray(pos, { x: right.x, y: 0, z: right.z });
      const hitL = world.castRay(rayL, 1.0, true);
      const hitR = world.castRay(rayR, 1.0, true);

      if (hitL) {
        isWallRunning.current = true;
        wallSide.current = 'left';
      } else if (hitR) {
        isWallRunning.current = true;
        wallSide.current = 'right';
      }
    }

    const forward = new THREE.Vector3();
    camera.getWorldDirection(forward);
    forward.y = 0;
    forward.normalize();

    const right = new THREE.Vector3();
    right.crossVectors(forward, camera.up).normalize();

    const joyMoveZ = -mobileInput.move.y;
    const joyMoveX = mobileInput.move.x;

    const combinedMoveZ = (k.w || k.arrowup ? 1 : 0) - (k.s || k.arrowdown ? 1 : 0) + joyMoveZ;
    const combinedMoveX = (k.d || k.arrowright ? 1 : 0) - (k.a || k.arrowleft ? 1 : 0) + joyMoveX;

    const direction = new THREE.Vector3();
    direction.addScaledVector(forward, combinedMoveZ);
    direction.addScaledVector(right, combinedMoveX);
    
    if (direction.lengthSq() > 0) {
      if (direction.lengthSq() > 1) direction.normalize();
      direction.multiplyScalar(currentSpeed);
    }

    // Jump
    if (k[' '] && (isGrounded || isWallRunning.current)) {
      velocity.y = 10;
      if (isWallRunning.current) {
        // Push away from wall
        const pushDir = wallSide.current === 'left' ? right : right.clone().negate();
        direction.addScaledVector(pushDir, 10);
      }
      k[' '] = false; // Prevent auto-jump
    }

    // Wall run gravity reduction
    if (isWallRunning.current) {
      velocity.y = Math.max(velocity.y, -2);
      direction.addScaledVector(forward, currentSpeed);
    }

    // Grapple pulling force
    if (grapplePoint.current) {
      const grappleDir = new THREE.Vector3().subVectors(grapplePoint.current, camera.position).normalize();
      direction.addScaledVector(grappleDir, 25);
      velocity.y = Math.max(velocity.y, grappleDir.y * 20);
      
      if (grappleLineRef.current) {
        const start = new THREE.Vector3();
        gunBarrelRef.current?.getWorldPosition(start) || start.copy(camera.position);
        const localStart = grappleLineRef.current.worldToLocal(start.clone());
        const localEnd = grappleLineRef.current.worldToLocal(grapplePoint.current.clone());
        
        const positions = new Float32Array([
          localStart.x, localStart.y, localStart.z,
          localEnd.x, localEnd.y, localEnd.z
        ]);
        grappleLineRef.current.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        grappleLineRef.current.geometry.attributes.position.needsUpdate = true;
        grappleLineRef.current.visible = true;
      }
    } else if (grappleLineRef.current) {
      grappleLineRef.current.visible = false;
    }

    // Grapple Prediction
    if (!grapplePoint.current) {
      const raycaster = new THREE.Raycaster();
      raycaster.setFromCamera(new THREE.Vector2(0, 0), camera);
      const rayStart = camera.position.clone().add(raycaster.ray.direction.clone().multiplyScalar(0.8));
      const ray = new rapier.Ray(rayStart, raycaster.ray.direction);
      const hit = world.castRay(ray, 50, true);
      if (hit) {
        const hitPoint = ray.pointAt(hit.timeOfImpact);
        grappleTarget.current = new THREE.Vector3(hitPoint.x, hitPoint.y, hitPoint.z);
        if (predictionLineRef.current) {
          const start = new THREE.Vector3();
          gunBarrelRef.current?.getWorldPosition(start) || start.copy(camera.position);
          const localStart = predictionLineRef.current.worldToLocal(start.clone());
          const localEnd = predictionLineRef.current.worldToLocal(grappleTarget.current.clone());
          const positions = new Float32Array([localStart.x, localStart.y, localStart.z, localEnd.x, localEnd.y, localEnd.z]);
          predictionLineRef.current.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
          predictionLineRef.current.geometry.attributes.position.needsUpdate = true;
          predictionLineRef.current.visible = true;
        }
      } else {
        grappleTarget.current = null;
        if (predictionLineRef.current) predictionLineRef.current.visible = false;
      }
    } else {
      if (predictionLineRef.current) predictionLineRef.current.visible = false;
    }

    body.current.setLinvel({ x: direction.x, y: velocity.y, z: direction.z }, true);

    // Camera effects
    let targetFOV = 75;
    if (isSprinting.current) targetFOV = 85;
    if (isSliding.current) targetFOV = 90;
    if (camera instanceof THREE.PerspectiveCamera) {
      camera.fov = THREE.MathUtils.lerp(camera.fov, targetFOV, delta * 5);
      camera.updateProjectionMatrix();
    }

    // Camera tilt for wall run
    let targetTilt = 0;
    if (isWallRunning.current) targetTilt = wallSide.current === 'left' ? -0.15 : 0.15;
    camera.rotation.z = THREE.MathUtils.lerp(camera.rotation.z, targetTilt, delta * 5);

    // Mobile Look Rotation
    if (Math.abs(mobileInput.look.x) > 0.01 || Math.abs(mobileInput.look.y) > 0.01) {
      const lookSpeed = 2.0 * delta;
      camera.rotation.y -= mobileInput.look.x * lookSpeed;
      camera.rotation.x -= mobileInput.look.y * lookSpeed;
      camera.rotation.x = Math.max(-Math.PI / 2 + 0.1, Math.min(Math.PI / 2 - 0.1, camera.rotation.x));
    }

    // Update camera position
    const eyeHeight = isSliding.current ? 0.8 : 1.6;
    camera.position.set(pos.x, THREE.MathUtils.lerp(camera.position.y, pos.y + eyeHeight, delta * 10), pos.z);

    // Sync gun
    if (gunGroupRef.current) {
      gunGroupRef.current.position.copy(camera.position);
      gunGroupRef.current.quaternion.copy(camera.quaternion);
    }
    
    // Recover recoil
    if (gunVisualRef.current) {
      gunVisualRef.current.position.z = THREE.MathUtils.lerp(gunVisualRef.current.position.z, -0.6, delta * 15);
      gunVisualRef.current.rotation.x = THREE.MathUtils.lerp(gunVisualRef.current.rotation.x, 0, delta * 15);
    }

    // Emit position
    const now = Date.now();
    if (now - lastEmitTime.current > 50) {
      updatePlayerPosition([pos.x, pos.y, pos.z], camera.rotation.y);
      lastEmitTime.current = now;
    }
  });

  useEffect(() => {
    const handleClick = () => {
      if (document.pointerLockElement && gameState === 'playing' && playerState === 'active') {
        shoot();
      }
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
  }, [gameState, playerState, camera, world, rapier, hitEnemy, addParticles, addLaser]);

  useEffect(() => {
    const handleError = () => {
      // Silently handle pointer lock errors which can happen in iframes
    };
    document.addEventListener('pointerlockerror', handleError);
    return () => document.removeEventListener('pointerlockerror', handleError);
  }, []);

  return (
    <>
      {!isTouchDevice.current && gameState === 'playing' && <PointerLockControls makeDefault />}
      <RigidBody
        ref={body}
        colliders={false}
        mass={1}
        type="dynamic"
        position={[0, 2, 0]}
        enabledRotations={[false, false, false]}
        userData={{ name: 'player' }}
        friction={0}
      >
        <CapsuleCollider args={[0.5, 0.5]} position={[0, 1, 0]} friction={0} />
      </RigidBody>

      {/* First Person Gun */}
      <group ref={gunGroupRef}>
        <group ref={gunVisualRef} position={[0.4, -0.3, -0.6]}>
          {/* Main body */}
          <mesh position={[0, 0, 0.2]}>
            <boxGeometry args={[0.1, 0.15, 0.4]} />
            <meshStandardMaterial color="#222" metalness={0.8} roughness={0.2} />
          </mesh>
          {/* Barrel */}
          <mesh position={[0, 0.05, -0.15]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.03, 0.03, 0.3, 8]} />
            <meshStandardMaterial color="#111" metalness={0.9} roughness={0.1} />
          </mesh>
          {/* Neon accents */}
          <mesh position={[0, 0.08, 0.1]}>
            <boxGeometry args={[0.11, 0.02, 0.2]} />
            <meshBasicMaterial color="#00ffff" toneMapped={false} />
          </mesh>
          <mesh position={[0, 0.05, -0.25]} rotation={[Math.PI / 2, 0, 0]}>
            <cylinderGeometry args={[0.035, 0.035, 0.05, 8]} />
            <meshBasicMaterial color="#ff00ff" toneMapped={false} />
          </mesh>
          {/* Barrel Tip Reference */}
          <group ref={gunBarrelRef} position={[0, 0.05, -0.3]} />
        </group>

        {/* Shield Visual */}
        {isShielding.current && (
          <mesh position={[0, 0, -0.5]}>
            <sphereGeometry args={[1.2, 32, 32]} />
            <meshStandardMaterial 
              color="#00ffff" 
              transparent 
              opacity={0.2} 
              emissive="#00ffff"
              emissiveIntensity={2}
              wireframe
            />
          </mesh>
        )}

        {/* Grapple Line */}
        {grapplePoint.current && (
          <primitive object={grappleLine} ref={grappleLineRef} />
        )}

        {/* Grapple Prediction Line */}
        <primitive object={predictionLine} ref={predictionLineRef} />
      </group>
    </>
  );
}
