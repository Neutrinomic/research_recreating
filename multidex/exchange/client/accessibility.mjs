import assert from 'node:assert/strict';

// Called with Alice funded and Bo's 1 ckBTC ask resting at 100 ckUSDC.
// The review is dismissed by keyboard. No command is confirmed.
export async function verifyA11y({page,click,fill,select,read,confirm,ready}) {
  const desktop={width:1280,height:940};
  const mobile={width:320,height:568};
  const price=await page.locator('#price').inputValue();
  const quantity=await page.locator('#quantity').inputValue();
  const key=name=>page.keyboard.press(name);
  const focused=id=>page.waitForFunction(id=>document.activeElement?.id===id,id);
  const dialog=page.getByRole('dialog',{name:/buy .*ckBTC/i});
  const details=dialog.getByRole('region',{name:'Review details'});
  const ask=page.getByRole('button',{name:/Ask price 100 ckUSDC, size 1 ckBTC.*Copy price/i});

  async function checkLayout(width){
    const issues=await page.evaluate(()=>{
      const failures=[];
      if(document.documentElement.scrollWidth>innerWidth)failures.push('page overflow');
      for(const node of document.querySelectorAll('button,select,input,summary,a')){
        const {height,width}=node.getBoundingClientRect();
        if(height && width && (height<44 || width<44))failures.push(node.id||node.innerText);
      }
      return failures;
    });
    assert.deepEqual(issues,[],'page width and visible target sizes at '+width+'px');
    assert.equal(await page.getByRole('navigation',{name:'Exchange sections'}).count(),1);
    for(const name of ['Order side','Transfer direction']){
      const group=page.getByRole('group',{name});
      assert.equal(await group.getByRole('button').count(),2);
      assert.equal(await group.getByRole('button',{pressed:true}).count(),1);
    }
    for(const [name,count] of [['Exchange balances',4],['Transfer history',5]]){
      const table=page.getByRole('table',{name});
      assert.equal(await table.count(),1,name);
      assert.equal(await table.getByRole('columnheader').count(),count,name+' headers');
      const rows=table.getByRole('row');
      assert.ok(await rows.count()>=2,name+' has a header and data');
      assert.equal(await rows.nth(1).getByRole('cell').count(),count,name+' cells');
    }
    assert.equal(await ask.count(),1,'price, side, quantity and unit are announced');
  }
  async function checkActions(){
    const visible=await dialog.evaluate(node=>{
      const area=node.getBoundingClientRect();
      const bounds=node.querySelector('#review .reviewDetails');
      return area.left>=0 && area.top>=0 && area.right<=innerWidth && area.bottom<=innerHeight &&
        node.scrollWidth<=node.clientWidth && bounds.scrollWidth<=bounds.clientWidth &&
        ['back','confirm'].every(id=>{
          const button=document.getElementById(id);
          const rect=button.getBoundingClientRect();
          return rect.width>=44 && rect.height>=44 && rect.top>=area.top && rect.bottom<=area.bottom &&
            rect.left>=area.left && rect.right<=area.right &&
            document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)===button;
        });
    });
    assert.ok(visible,'both actions are visible and reachable without moving the review text');
  }
  try{
    await ready();
    assert.equal(await page.locator('#user').inputValue(),'Alice');
    assert.equal(await page.locator('#buy').getAttribute('aria-pressed'),'true');
    for(const viewport of [desktop,mobile]){
      await page.setViewportSize(viewport);
      await checkLayout(viewport.width);
      await page.getByRole('link',{name:'Skip to exchange'}).focus();
      await key('Enter');
      await focused('main');
      await ask.focus();
      await key('Enter');
      await focused('quantity');
      assert.equal(await page.locator('#price').inputValue(),'100');
      await fill('quantity','1');
      await page.locator('#reviewOrder').focus();
      await key('Enter');
      await dialog.waitFor();
      assert.match(await read('terms'),/100\.1 ckUSDC/);
      assert.ok(await dialog.evaluate(node=>node.contains(document.activeElement) &&
        document.activeElement.id!=='confirm'),'focus starts on a safe element inside the dialog');
      await checkActions();
      if(viewport===mobile){
        assert.ok(await details.evaluate(node=>node.scrollHeight>node.clientHeight),'long review scrolls');
        await details.focus();
        await key('Home');
        await page.waitForFunction(()=>document.querySelector('#review .reviewDetails').scrollTop===0);
        await checkActions();
        await key('End');
        await page.waitForFunction(()=>{
          const node=document.querySelector('#review .reviewDetails');
          return node.scrollTop>0 && node.scrollHeight-node.clientHeight-node.scrollTop<2;
        });
        await checkActions();
      }
      await key('Escape');
      await dialog.waitFor({state:'hidden'});
      await focused('reviewOrder');
      if(viewport===mobile){
        // The previous review ended at the request key. Reopening must reveal
        // the transaction heading and price without scrolling back manually.
        await key('Enter');
        await dialog.waitFor();
        assert.equal(await details.evaluate(node=>node.scrollTop),0,'review reopens at its heading');
        await key('Escape');
        await dialog.waitFor({state:'hidden'});
        await focused('reviewOrder');
      }
    }
  }finally{
    await page.setViewportSize(desktop);
    if(await page.locator('#review').isVisible())await key('Escape');
    await fill('price',price);
    await fill('quantity',quantity);
  }
}
