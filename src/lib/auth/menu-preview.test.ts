import { test, expect, vi } from 'vitest';
import { menuPreview } from './menu-preview';
import type { AuthUser } from '@/lib/types';

test('menu hints are display-only, isolated and cleared on expiry or account change', () => {
  let value = '';
  vi.stubGlobal('sessionStorage',{getItem:()=>value,setItem:(_:string,v:string)=>{value=v},removeItem:()=>{value=''}});
  try {
    const user = {id:'a', username:'alice', displayName:'Alice', avatar:'', role:'admin',email:'private',profileId:'private'} as AuthUser;
    menuPreview('a', user);
    expect(menuPreview('a')).toEqual({username:'alice',displayName:'Alice',avatar:''});
    expect(value).not.toMatch(/admin|private/);
    expect(menuPreview('b')).toBeNull();
    expect(menuPreview('a')).toBeNull();
    menuPreview('b',{...user,id:'b',username:'bob',displayName:'Bob'});
    expect(menuPreview('b')?.displayName).toBe('Bob');
    menuPreview(null);
    expect(menuPreview('b')).toBeNull();
  } finally { vi.unstubAllGlobals(); }
});
